import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, getTableColumns, gt, isNull, lt, sql } from "drizzle-orm";
import { mysqlSchema, varchar } from "drizzle-orm/mysql-core";
import { mysqlAdmin, mysqlBillingLedger, mysqlModelRouting, mysqlNativeGptImageApproval, mysqlNativeGptImageEnvironment, mysqlNativeGptImagePlan, mysqlNativeGptImageProject, mysqlNativeGptImageQuota, mysqlSettings, mysqlSourceMapping, mysqlUser, mysqlWallet, mysqlWebSession } from "./schema";
import type { AdminDatabase, WalletRecord } from "./schema";
import type { NativeGptImagePlanPayload, NativeGptImagePlanStatus, NativeGptImageProjectRecord } from "./schema";
import type { DataSource } from "./index";
import { maxWalletMicros, validateWalletAmount, walletBalanceOverflow, walletSettlementExceeded, walletStateConflict } from "./billing";

const informationColumns = mysqlSchema("information_schema").table("COLUMNS", {
  tableSchema: varchar("TABLE_SCHEMA", { length: 64 }).notNull(),
  tableName: varchar("TABLE_NAME", { length: 64 }).notNull(),
  columnName: varchar("COLUMN_NAME", { length: 64 }).notNull(),
});
const informationTables = mysqlSchema("information_schema").table("TABLES", {
  tableSchema: varchar("TABLE_SCHEMA", { length: 64 }).notNull(),
  tableName: varchar("TABLE_NAME", { length: 64 }).notNull(),
  engine: varchar("ENGINE", { length: 64 }),
});

export function connectMysql(config: Extract<DataSource, { provider: "mysql" }>["mysql"]): AdminDatabase {
  const client = mysql.createPool({ ...config, connectionLimit: 5, ...(config.ssl ? { ssl: { ...config.ssl, rejectUnauthorized: true } } : {}) });
  const db = drizzle(client);
  let accountColumn: boolean | undefined;
  let initialized = false;
  let billingEngine: Promise<void> | undefined;
  async function columns(tableName = "multiTenantAdmin") {
    return db.select({ columnName: informationColumns.columnName }).from(informationColumns).where(and(
      eq(informationColumns.tableSchema, config.database), eq(informationColumns.tableName, tableName),
    ));
  }
  function errorCode(error: unknown) {
    const failure = error as { code?: string; cause?: { code?: string } };
    return failure.cause?.code ?? failure.code;
  }
  function requireWallet(wallet: WalletRecord | undefined) {
    if (!wallet || !Number.isSafeInteger(wallet.balanceMicros) || !Number.isSafeInteger(wallet.reservedMicros)
      || wallet.balanceMicros < 0 || wallet.balanceMicros > maxWalletMicros || wallet.reservedMicros < 0
      || wallet.reservedMicros > wallet.balanceMicros) walletStateConflict();
    return wallet;
  }
  async function requireBillingEngine() {
    if (billingEngine) return billingEngine;
    const checking = (async () => {
      const tables = await db.select({ engine: informationTables.engine }).from(informationTables).where(and(
        eq(informationTables.tableSchema, config.database),
        sql`${informationTables.tableName} IN (${"multiTenantWallet"}, ${"multiTenantBillingLedger"})`,
      ));
      if (tables.length !== 2 || tables.some(table => table.engine?.toLowerCase() !== "innodb")) {
        throw Object.assign(new Error("钱包数据表尚未初始化或存储引擎不支持事务"), { code: "walletStorageUnavailable", status: 503 });
      }
    })();
    billingEngine = checking;
    try { await checking; }
    catch (error) {
      if (billingEngine === checking) billingEngine = undefined;
      throw error;
    }
  }
  const insufficientWallet = new Error("余额不足");
  return {
    async initializeBilling() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantWallet (
        userId VARCHAR(36) NOT NULL,
        currency ENUM('CNY', 'USD') NOT NULL,
        balanceMicros BIGINT NOT NULL DEFAULT 0,
        reservedMicros BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (userId, currency),
        CHECK (balanceMicros >= 0 AND balanceMicros <= 9007199254740991),
        CHECK (reservedMicros >= 0 AND reservedMicros <= balanceMicros)
      ) ENGINE=InnoDB`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantBillingLedger (
        requestId VARCHAR(36) PRIMARY KEY,
        userId VARCHAR(36) NOT NULL,
        currency ENUM('CNY', 'USD') NOT NULL,
        kind ENUM('credit', 'model') NOT NULL,
        status ENUM('reserved', 'settled', 'released') NOT NULL,
        requestHash VARCHAR(64) NOT NULL,
        reservedMicros BIGINT NOT NULL DEFAULT 0,
        amountMicros BIGINT NOT NULL DEFAULT 0,
        details JSON NOT NULL,
        \`usage\` JSON,
        createdAt BIGINT NOT NULL,
        updatedAt BIGINT NOT NULL,
        INDEX multiTenantBillingLedgerUserCreatedAt (userId, createdAt),
        CHECK (reservedMicros >= 0 AND reservedMicros <= 9007199254740991),
        CHECK (amountMicros >= 0 AND amountMicros <= 9007199254740991)
      ) ENGINE=InnoDB`);
      await requireBillingEngine();
    },
    async getWallets(userId) {
      try {
        const wallets = await db.select().from(mysqlWallet).where(eq(mysqlWallet.userId, userId)).orderBy(asc(mysqlWallet.currency));
        return wallets.map(requireWallet);
      }
      catch (error) {
        if (errorCode(error) === "ER_NO_SUCH_TABLE") return [];
        throw error;
      }
    },
    async getBillingRecord(requestId) {
      try { return (await db.select().from(mysqlBillingLedger).where(eq(mysqlBillingLedger.requestId, requestId)).limit(1))[0]; }
      catch (error) {
        if (errorCode(error) === "ER_NO_SUCH_TABLE") return;
        throw error;
      }
    },
    async listBillingRecords(userId, limit) {
      try {
        return await db.select().from(mysqlBillingLedger).where(eq(mysqlBillingLedger.userId, userId))
          .orderBy(desc(mysqlBillingLedger.createdAt), desc(mysqlBillingLedger.requestId)).limit(limit);
      } catch (error) {
        if (errorCode(error) === "ER_NO_SUCH_TABLE") return [];
        throw error;
      }
    },
    async creditWallet(record) {
      validateWalletAmount(record.amountMicros);
      await requireBillingEngine();
      return db.transaction(async tx => {
        try {
          await tx.insert(mysqlBillingLedger).values({ ...record, kind: "credit", status: "settled", reservedMicros: 0,
            usage: null, updatedAt: record.createdAt });
        } catch (error) {
          if (errorCode(error) === "ER_DUP_ENTRY") return "duplicate" as const;
          throw error;
        }
        // 所有资金事务先锁请求流水，再锁钱包；不能反向持锁等待其他流水。
        await tx.insert(mysqlWallet).values({ userId: record.userId, currency: record.currency, balanceMicros: 0, reservedMicros: 0 })
          .onDuplicateKeyUpdate({ set: { userId: record.userId } });
        const [found] = await tx.select().from(mysqlWallet)
          .where(and(eq(mysqlWallet.userId, record.userId), eq(mysqlWallet.currency, record.currency))).limit(1).for("update");
        const wallet = requireWallet(found);
        if (wallet.balanceMicros > maxWalletMicros - record.amountMicros) walletBalanceOverflow();
        if (record.amountMicros > 0) {
          const [result] = await tx.update(mysqlWallet).set({ balanceMicros: sql`${mysqlWallet.balanceMicros} + ${record.amountMicros}` })
            .where(and(eq(mysqlWallet.userId, record.userId), eq(mysqlWallet.currency, record.currency),
              sql`${mysqlWallet.balanceMicros} <= ${maxWalletMicros - record.amountMicros}`));
          if (result.affectedRows !== 1) walletStateConflict();
        }
        return "created" as const;
      });
    },
    async reserveWallet(record) {
      validateWalletAmount(record.reservedMicros);
      await requireBillingEngine();
      try {
        return await db.transaction(async tx => {
          try {
            await tx.insert(mysqlBillingLedger).values({ ...record, kind: "model", status: "reserved", amountMicros: 0,
              usage: null, updatedAt: record.createdAt });
          } catch (error) {
            if (errorCode(error) === "ER_DUP_ENTRY") return "duplicate" as const;
            throw error;
          }
          await tx.insert(mysqlWallet).values({ userId: record.userId, currency: record.currency, balanceMicros: 0, reservedMicros: 0 })
            .onDuplicateKeyUpdate({ set: { userId: record.userId } });
          const [found] = await tx.select().from(mysqlWallet)
            .where(and(eq(mysqlWallet.userId, record.userId), eq(mysqlWallet.currency, record.currency))).limit(1).for("update");
          const wallet = requireWallet(found);
          // 抛出仅用于事务回滚；余额不足时，新流水与零钱包都不提交。
          if (wallet.balanceMicros - wallet.reservedMicros < record.reservedMicros) throw insufficientWallet;
          if (record.reservedMicros > 0) {
            const [result] = await tx.update(mysqlWallet).set({ reservedMicros: sql`${mysqlWallet.reservedMicros} + ${record.reservedMicros}` })
              .where(and(eq(mysqlWallet.userId, record.userId), eq(mysqlWallet.currency, record.currency),
                sql`${mysqlWallet.balanceMicros} - ${mysqlWallet.reservedMicros} >= ${record.reservedMicros}`));
            if (result.affectedRows !== 1) walletStateConflict();
          }
          return "created" as const;
        });
      } catch (error) {
        if (error === insufficientWallet) return "insufficient";
        throw error;
      }
    },
    async settleWallet(requestId, userId, amountMicros, usage, at) {
      validateWalletAmount(amountMicros);
      await requireBillingEngine();
      return db.transaction(async tx => {
        const [record] = await tx.select().from(mysqlBillingLedger).where(eq(mysqlBillingLedger.requestId, requestId)).limit(1).for("update");
        if (!record || record.userId !== userId || record.kind !== "model" || record.status !== "reserved") return false;
        if (!Number.isSafeInteger(record.reservedMicros) || record.reservedMicros < 0 || record.reservedMicros > maxWalletMicros
          || record.amountMicros !== 0) walletStateConflict();
        if (amountMicros > record.reservedMicros) walletSettlementExceeded();
        const [found] = await tx.select().from(mysqlWallet)
          .where(and(eq(mysqlWallet.userId, userId), eq(mysqlWallet.currency, record.currency))).limit(1).for("update");
        const wallet = requireWallet(found);
        if (wallet.reservedMicros < record.reservedMicros || wallet.balanceMicros < amountMicros) walletStateConflict();
        if (record.reservedMicros > 0 || amountMicros > 0) {
          const [result] = await tx.update(mysqlWallet).set({ balanceMicros: sql`${mysqlWallet.balanceMicros} - ${amountMicros}`,
            reservedMicros: sql`${mysqlWallet.reservedMicros} - ${record.reservedMicros}` })
            .where(and(eq(mysqlWallet.userId, userId), eq(mysqlWallet.currency, record.currency),
              sql`${mysqlWallet.balanceMicros} >= ${amountMicros}`, sql`${mysqlWallet.reservedMicros} >= ${record.reservedMicros}`));
          if (result.affectedRows !== 1) walletStateConflict();
        }
        const [result] = await tx.update(mysqlBillingLedger).set({ status: "settled", amountMicros, usage, updatedAt: at })
          .where(and(eq(mysqlBillingLedger.requestId, requestId), eq(mysqlBillingLedger.userId, userId), eq(mysqlBillingLedger.status, "reserved")));
        if (result.affectedRows !== 1) walletStateConflict();
        return true;
      });
    },
    async releaseWallet(requestId, userId, at, usage) {
      await requireBillingEngine();
      return db.transaction(async tx => {
        const [record] = await tx.select().from(mysqlBillingLedger).where(eq(mysqlBillingLedger.requestId, requestId)).limit(1).for("update");
        if (!record || record.userId !== userId || record.kind !== "model" || record.status !== "reserved") return false;
        if (!Number.isSafeInteger(record.reservedMicros) || record.reservedMicros < 0 || record.reservedMicros > maxWalletMicros
          || record.amountMicros !== 0) walletStateConflict();
        const [found] = await tx.select().from(mysqlWallet)
          .where(and(eq(mysqlWallet.userId, userId), eq(mysqlWallet.currency, record.currency))).limit(1).for("update");
        const wallet = requireWallet(found);
        if (wallet.reservedMicros < record.reservedMicros) walletStateConflict();
        if (record.reservedMicros > 0) {
          const [result] = await tx.update(mysqlWallet).set({ reservedMicros: sql`${mysqlWallet.reservedMicros} - ${record.reservedMicros}` })
            .where(and(eq(mysqlWallet.userId, userId), eq(mysqlWallet.currency, record.currency),
              sql`${mysqlWallet.reservedMicros} >= ${record.reservedMicros}`));
          if (result.affectedRows !== 1) walletStateConflict();
        }
        const [result] = await tx.update(mysqlBillingLedger).set({ status: "released", amountMicros: 0, usage: usage ?? record.usage, updatedAt: at })
          .where(and(eq(mysqlBillingLedger.requestId, requestId), eq(mysqlBillingLedger.userId, userId), eq(mysqlBillingLedger.status, "reserved")));
        if (result.affectedRows !== 1) walletStateConflict();
        return true;
      });
    },
    async initializeSettings() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantSettings (
        id INT PRIMARY KEY,
        registrationEnabled BOOLEAN NOT NULL DEFAULT TRUE
      )`);
      await db.insert(mysqlSettings).values({ id: 1, registrationEnabled: true }).onDuplicateKeyUpdate({ set: { id: 1 } });
    },
    async getRegistrationEnabled() {
      try {
        const [settings] = await db.select({ enabled: mysqlSettings.registrationEnabled }).from(mysqlSettings).where(eq(mysqlSettings.id, 1)).limit(1);
        return settings?.enabled ?? true;
      } catch (error) {
        const failure = error as { code?: string; cause?: { code?: string } };
        if ((failure.cause?.code ?? failure.code) === "ER_NO_SUCH_TABLE") return true;
        throw error;
      }
    },
    async setRegistrationEnabled(enabled) {
      await db.insert(mysqlSettings).values({ id: 1, registrationEnabled: enabled }).onDuplicateKeyUpdate({ set: { registrationEnabled: enabled } });
    },
    async getSourceMapping() {
      try {
        const [mapping] = await db.select({ mappings: mysqlSourceMapping.mappings, revision: mysqlSourceMapping.revision })
          .from(mysqlSourceMapping).where(eq(mysqlSourceMapping.id, 1)).limit(1);
        return mapping;
      } catch (error) {
        const failure = error as { code?: string; cause?: { code?: string } };
        if ((failure.cause?.code ?? failure.code) === "ER_NO_SUCH_TABLE") return;
        throw error;
      }
    },
    async initializeSourceMapping() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantSourceMapping (
        id INT PRIMARY KEY,
        mappings JSON NOT NULL,
        revision INT NOT NULL
      )`);
    },
    async writeSourceMapping(mappings, expectedRevision) {
      if (expectedRevision === 0) {
        try {
          await db.insert(mysqlSourceMapping).values({ id: 1, mappings, revision: 1 });
          return true;
        } catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) === "ER_DUP_ENTRY") return false;
          throw error;
        }
      }
      const [result] = await db.update(mysqlSourceMapping).set({ mappings, revision: expectedRevision + 1 })
        .where(and(eq(mysqlSourceMapping.id, 1), eq(mysqlSourceMapping.revision, expectedRevision)));
      return result.affectedRows === 1;
    },
    async getModelRouting() {
      try {
        const [routing] = await db.select({ configuration: mysqlModelRouting.configuration, revision: mysqlModelRouting.revision })
          .from(mysqlModelRouting).where(eq(mysqlModelRouting.id, 1)).limit(1);
        return routing;
      } catch (error) {
        const failure = error as { code?: string; cause?: { code?: string } };
        if ((failure.cause?.code ?? failure.code) === "ER_NO_SUCH_TABLE") return;
        throw error;
      }
    },
    async initializeModelRouting() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantModelRouting (
        id INT PRIMARY KEY,
        configuration JSON NOT NULL,
        revision INT NOT NULL
      )`);
    },
    async writeModelRouting(configuration, expectedRevision) {
      if (expectedRevision === 0) {
        try {
          await db.insert(mysqlModelRouting).values({ id: 1, configuration, revision: 1 });
          return true;
        } catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) === "ER_DUP_ENTRY") return false;
          throw error;
        }
      }
      const [result] = await db.update(mysqlModelRouting).set({ configuration, revision: expectedRevision + 1 })
        .where(and(eq(mysqlModelRouting.id, 1), eq(mysqlModelRouting.revision, expectedRevision)));
      return result.affectedRows === 1;
    },
    async initialize() {
      if (initialized) return;
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantAdmin (
        id INT PRIMARY KEY,
        userName VARCHAR(64) NOT NULL DEFAULT 'admin',
        passwordHash VARCHAR(255) NOT NULL,
        sessionHash VARCHAR(64),
        sessionExpiresAt BIGINT NOT NULL DEFAULT 0,
        failedAttempts INT NOT NULL DEFAULT 0,
        lockedUntil BIGINT NOT NULL DEFAULT 0
      )`);
      if (!(await columns()).some(column => column.columnName === "userName")) {
        try { await db.execute(sql`ALTER TABLE multiTenantAdmin ADD COLUMN userName VARCHAR(64) NOT NULL DEFAULT 'admin'`); }
        catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) !== "ER_DUP_FIELDNAME") throw error;
          if (!(await columns()).some(column => column.columnName === "userName")) throw error;
        }
      }
      accountColumn = true;
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantUser (
        id VARCHAR(36) PRIMARY KEY,
        userName VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        userNameKey VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
        passwordHash VARCHAR(255) NOT NULL,
        failedAttempts INT NOT NULL DEFAULT 0,
        lockedUntil BIGINT NOT NULL DEFAULT 0,
        settings JSON,
        settingsRevision INT NOT NULL DEFAULT 0,
        disabled BOOLEAN NOT NULL DEFAULT FALSE,
        authVersion INT NOT NULL DEFAULT 0,
        createdAt BIGINT NOT NULL DEFAULT 0,
        lastLoginAt BIGINT NOT NULL DEFAULT 0
      )`);
      const userColumns = await columns("multiTenantUser");
      for (const [name, migration] of [
        ["settings", sql`ALTER TABLE multiTenantUser ADD COLUMN settings JSON`],
        ["settingsRevision", sql`ALTER TABLE multiTenantUser ADD COLUMN settingsRevision INT NOT NULL DEFAULT 0`],
        ["disabled", sql`ALTER TABLE multiTenantUser ADD COLUMN disabled BOOLEAN NOT NULL DEFAULT FALSE`],
        ["authVersion", sql`ALTER TABLE multiTenantUser ADD COLUMN authVersion INT NOT NULL DEFAULT 0`],
        ["createdAt", sql`ALTER TABLE multiTenantUser ADD COLUMN createdAt BIGINT NOT NULL DEFAULT 0`],
        ["lastLoginAt", sql`ALTER TABLE multiTenantUser ADD COLUMN lastLoginAt BIGINT NOT NULL DEFAULT 0`],
      ] as const) {
        if (userColumns.some(column => column.columnName === name)) continue;
        try { await db.execute(migration); }
        catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) !== "ER_DUP_FIELDNAME"
            || !(await columns("multiTenantUser")).some(column => column.columnName === name)) throw error;
        }
      }
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantWebSession (
        tokenHash VARCHAR(64) PRIMARY KEY,
        userId VARCHAR(36) NOT NULL,
        role ENUM('admin', 'user') NOT NULL,
        expiresAt BIGINT NOT NULL,
        authVersion INT NOT NULL DEFAULT 0
      )`);
      if (!(await columns("multiTenantWebSession")).some(column => column.columnName === "authVersion")) {
        try { await db.execute(sql`ALTER TABLE multiTenantWebSession ADD COLUMN authVersion INT NOT NULL DEFAULT 0`); }
        catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) !== "ER_DUP_FIELDNAME"
            || !(await columns("multiTenantWebSession")).some(column => column.columnName === "authVersion")) throw error;
        }
      }
      initialized = true;
    },
    async getAdmin() {
      if (accountColumn === undefined) {
        const current = await columns();
        if (!current.length) return;
        accountColumn = current.some(column => column.columnName === "userName");
      }
      return (await db.select({ ...getTableColumns(mysqlAdmin), userName: accountColumn ? mysqlAdmin.userName : sql<string>`${"admin"}` })
        .from(mysqlAdmin).where(eq(mysqlAdmin.id, 1)).limit(1))[0];
    },
    async createAdmin(userName, passwordHash) {
      await db.insert(mysqlAdmin).values({ id: 1, userName, passwordHash });
    },
    async updateAdmin(values) {
      await db.update(mysqlAdmin).set(values).where(eq(mysqlAdmin.id, 1));
    },
    async getUser(userNameKey) {
      return (await db.select().from(mysqlUser).where(eq(mysqlUser.userNameKey, userNameKey)).limit(1))[0];
    },
    async getUserById(id) {
      return (await db.select().from(mysqlUser).where(eq(mysqlUser.id, id)).limit(1))[0];
    },
    async createUser(user) {
      await db.insert(mysqlUser).values({ ...user, settings: {}, settingsRevision: 0 });
    },
    async updateUser(id, values, expectedAuthVersion) {
      await db.update(mysqlUser).set(values).where(and(eq(mysqlUser.id, id),
        expectedAuthVersion === undefined ? undefined : eq(mysqlUser.authVersion, expectedAuthVersion)));
    },
    async completeUserLogin(id, expectedAuthVersion, at) {
      const [result] = await db.update(mysqlUser).set({ failedAttempts: 0, lockedUntil: 0, lastLoginAt: at })
        .where(and(eq(mysqlUser.id, id), eq(mysqlUser.disabled, false), eq(mysqlUser.authVersion, expectedAuthVersion)));
      return result.affectedRows === 1;
    },
    async listUsers(options) {
      const pattern = `%${options.search.replace(/[!%_]/g, "!$&")}%`;
      const condition = and(options.search ? sql`${mysqlUser.userNameKey} LIKE ${pattern} ESCAPE '!'` : undefined,
        options.status === "all" ? undefined : eq(mysqlUser.disabled, options.status === "disabled"));
      const [total] = await db.select({ value: count() }).from(mysqlUser).where(condition);
      const items = await db.select({ id: mysqlUser.id, userName: mysqlUser.userName, disabled: mysqlUser.disabled,
        createdAt: mysqlUser.createdAt, lastLoginAt: mysqlUser.lastLoginAt }).from(mysqlUser).where(condition)
        .orderBy(desc(mysqlUser.createdAt), asc(mysqlUser.userNameKey)).limit(options.pageSize).offset((options.page - 1) * options.pageSize);
      return { items, total: total!.value };
    },
    async setUserDisabled(id, disabled) {
      const [result] = await db.update(mysqlUser).set({ disabled, authVersion: sql`${mysqlUser.authVersion} + 1` }).where(eq(mysqlUser.id, id));
      return result.affectedRows === 1;
    },
    async resetUserPassword(id, passwordHash) {
      const [result] = await db.update(mysqlUser).set({ passwordHash, failedAttempts: 0, lockedUntil: 0, authVersion: sql`${mysqlUser.authVersion} + 1` })
        .where(eq(mysqlUser.id, id));
      return result.affectedRows === 1;
    },
    async createWebSession(session) {
      await db.insert(mysqlWebSession).values(session);
    },
    async getWebSession(tokenHash) {
      try { return (await db.select().from(mysqlWebSession).where(eq(mysqlWebSession.tokenHash, tokenHash)).limit(1))[0]; }
      catch (error) {
        const failure = error as { code?: string; cause?: { code?: string } };
        if ((failure.cause?.code ?? failure.code) === "ER_NO_SUCH_TABLE") return;
        throw error;
      }
    },
    async expireWebSession(tokenHash) {
      await db.update(mysqlWebSession).set({ expiresAt: 0 }).where(eq(mysqlWebSession.tokenHash, tokenHash));
    },
    async writeUserSettings(userId, settings, expectedRevision) {
      const [result] = await db.update(mysqlUser).set({ settings, settingsRevision: expectedRevision + 1 })
        .where(and(eq(mysqlUser.id, userId), eq(mysqlUser.settingsRevision, expectedRevision)));
      return result.affectedRows === 1;
    },
    async initializeNativeGptImage(environmentId) {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS nativeGptImageEnvironment (
        id INT PRIMARY KEY, environmentId VARCHAR(36) NOT NULL
      ) ENGINE=InnoDB`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS nativeGptImageProject (
        projectId VARCHAR(256) PRIMARY KEY, environmentId VARCHAR(36) NOT NULL, directoryHash VARCHAR(64) NOT NULL,
        ownerUserId VARCHAR(255) NOT NULL, createdAt BIGINT NOT NULL
      ) ENGINE=InnoDB`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS nativeGptImagePlan (
        planId VARCHAR(36) PRIMARY KEY, projectId VARCHAR(256) NOT NULL, nodeId VARCHAR(256) NOT NULL,
        payload JSON NOT NULL, status ENUM('PREPARED','APPROVED','EXECUTING','SUBMITTED','SUCCEEDED','FAILED','UNKNOWN','CANCELLED') NOT NULL,
        upstreamTaskId VARCHAR(256), outputPath VARCHAR(4096), updatedAt BIGINT NOT NULL,
        UNIQUE KEY nativeGptImagePlanProjectNode (projectId, nodeId)
      ) ENGINE=InnoDB`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS nativeGptImageApproval (
        approvalId VARCHAR(36) PRIMARY KEY, planId VARCHAR(36) NOT NULL UNIQUE, bindingHash VARCHAR(64) NOT NULL,
        approvedBy VARCHAR(255) NOT NULL, expiresAt BIGINT NOT NULL, consumedAt BIGINT, revokedAt BIGINT
      ) ENGINE=InnoDB`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS nativeGptImageQuota (
        id INT PRIMARY KEY, successfulCount INT NOT NULL DEFAULT 0, activePlanId VARCHAR(36)
      ) ENGINE=InnoDB`);
      await db.execute(sql`INSERT IGNORE INTO nativeGptImageEnvironment (id, environmentId) VALUES (1, ${environmentId})`);
      await db.execute(sql`INSERT IGNORE INTO nativeGptImageQuota (id, successfulCount, activePlanId) VALUES (1, 0, NULL)`);
      const [environment] = await db.select({ environmentId: mysqlNativeGptImageEnvironment.environmentId })
        .from(mysqlNativeGptImageEnvironment).where(eq(mysqlNativeGptImageEnvironment.id, 1)).limit(1);
      if (!environment) throw new Error("原生图片环境身份初始化失败");
      return environment.environmentId;
    },
    async registerNativeGptImageProject(project: NativeGptImageProjectRecord) {
      return db.transaction(async tx => {
        const [current] = await tx.select().from(mysqlNativeGptImageProject).where(eq(mysqlNativeGptImageProject.projectId, project.projectId)).limit(1).for("update");
        if (current) return current.environmentId === project.environmentId && current.directoryHash === project.directoryHash && current.ownerUserId === project.ownerUserId;
        try { await tx.insert(mysqlNativeGptImageProject).values(project); return true; }
        catch (error) { if ((error as { code?: string }).code === "ER_DUP_ENTRY") return false; throw error; }
      });
    },
    async getNativeGptImageProject(projectId) {
      return (await db.select().from(mysqlNativeGptImageProject).where(eq(mysqlNativeGptImageProject.projectId, projectId)).limit(1))[0];
    },
    async createNativeGptImagePlan(payload: NativeGptImagePlanPayload) {
      try {
        await db.insert(mysqlNativeGptImagePlan).values({ planId: payload.planId, projectId: payload.projectId, nodeId: payload.nodeId,
          payload, status: "PREPARED", updatedAt: payload.createdAt });
        return true;
      } catch (error) { if ((error as { code?: string }).code === "ER_DUP_ENTRY") return false; throw error; }
    },
    async getNativeGptImagePlan(planId) {
      const value = (await db.select().from(mysqlNativeGptImagePlan).where(eq(mysqlNativeGptImagePlan.planId, planId)).limit(1))[0];
      return value && { payload: value.payload, status: value.status, ...(value.upstreamTaskId ? { upstreamTaskId: value.upstreamTaskId } : {}),
        ...(value.outputPath ? { outputPath: value.outputPath } : {}), updatedAt: value.updatedAt };
    },
    async getNativeGptImagePlanForNode(projectId, nodeId) {
      const value = (await db.select().from(mysqlNativeGptImagePlan).where(and(eq(mysqlNativeGptImagePlan.projectId, projectId), eq(mysqlNativeGptImagePlan.nodeId, nodeId))).limit(1))[0];
      return value && { payload: value.payload, status: value.status, ...(value.upstreamTaskId ? { upstreamTaskId: value.upstreamTaskId } : {}),
        ...(value.outputPath ? { outputPath: value.outputPath } : {}), updatedAt: value.updatedAt };
    },
    async approveNativeGptImagePlan(planId, bindingHash, approvedBy, now, expiresAt) {
      const rejected = Symbol("approvalRejected");
      try {
        return await db.transaction(async tx => {
          const [plan] = await tx.select().from(mysqlNativeGptImagePlan).where(eq(mysqlNativeGptImagePlan.planId, planId)).limit(1).for("update");
          if (!plan || plan.status !== "PREPARED" || plan.payload.bindingHash !== bindingHash || plan.payload.expiresAt <= now) throw rejected;
          await tx.insert(mysqlNativeGptImageApproval).values({ approvalId: randomUUID(), planId, bindingHash, approvedBy, expiresAt, consumedAt: null, revokedAt: null });
          const [changed] = await tx.update(mysqlNativeGptImagePlan).set({ status: "APPROVED", updatedAt: now })
            .where(and(eq(mysqlNativeGptImagePlan.planId, planId), eq(mysqlNativeGptImagePlan.status, "PREPARED")));
          if (changed.affectedRows !== 1) throw rejected;
          return true;
        });
      } catch (error) { if (error === rejected || (error as { code?: string }).code === "ER_DUP_ENTRY") return false; throw error; }
    },
    async claimNativeGptImagePlan(planId, bindingHash, now, maxSuccessful, allowUnapproved = false) {
      const rejected = Symbol("claimRejected");
      try {
        return await db.transaction(async tx => {
          const [slot] = await tx.update(mysqlNativeGptImageQuota).set({ activePlanId: planId })
            .where(maxSuccessful === null
              ? and(eq(mysqlNativeGptImageQuota.id, 1), isNull(mysqlNativeGptImageQuota.activePlanId))
              : and(eq(mysqlNativeGptImageQuota.id, 1), isNull(mysqlNativeGptImageQuota.activePlanId), lt(mysqlNativeGptImageQuota.successfulCount, maxSuccessful)));
          if (slot.affectedRows !== 1) throw rejected;
          const [plan] = await tx.select().from(mysqlNativeGptImagePlan).where(eq(mysqlNativeGptImagePlan.planId, planId)).limit(1).for("update");
          if (!plan || plan.payload.bindingHash !== bindingHash || plan.payload.expiresAt <= now) throw rejected;
          if (plan.status === "APPROVED") {
            const [approval] = await tx.update(mysqlNativeGptImageApproval).set({ consumedAt: now })
              .where(and(eq(mysqlNativeGptImageApproval.planId, planId), eq(mysqlNativeGptImageApproval.bindingHash, bindingHash),
                gt(mysqlNativeGptImageApproval.expiresAt, now), isNull(mysqlNativeGptImageApproval.consumedAt), isNull(mysqlNativeGptImageApproval.revokedAt)));
            if (approval.affectedRows !== 1) throw rejected;
          } else if (!allowUnapproved || plan.status !== "PREPARED") throw rejected;
          const [changed] = await tx.update(mysqlNativeGptImagePlan).set({ status: "EXECUTING", updatedAt: now })
            .where(and(eq(mysqlNativeGptImagePlan.planId, planId), eq(mysqlNativeGptImagePlan.status, plan.status)));
          if (changed.affectedRows !== 1) throw rejected;
          return true;
        });
      } catch (error) { if (error === rejected) return false; throw error; }
    },
    async transitionNativeGptImagePlan(planId, status: NativeGptImagePlanStatus, now, details = {}) {
      const rejected = Symbol("transitionRejected");
      try {
        return await db.transaction(async tx => {
          const [current] = await tx.select().from(mysqlNativeGptImagePlan).where(eq(mysqlNativeGptImagePlan.planId, planId)).limit(1).for("update");
          if (!current) throw rejected;
          if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(current.status)) return current.status === status;
          const allowed: Record<string, NativeGptImagePlanStatus[]> = {
            PREPARED: ["CANCELLED"], APPROVED: ["CANCELLED"], EXECUTING: ["EXECUTING", "SUBMITTED", "UNKNOWN", "SUCCEEDED", "FAILED"],
            SUBMITTED: ["SUBMITTED", "UNKNOWN", "SUCCEEDED", "FAILED", "CANCELLED"],
            UNKNOWN: ["SUBMITTED", "UNKNOWN", "SUCCEEDED", "FAILED", "CANCELLED"],
          };
          if (!allowed[current.status]?.includes(status)) throw rejected;
          if (status === "SUCCEEDED") {
            const [quota] = await tx.update(mysqlNativeGptImageQuota).set({ successfulCount: sql`${mysqlNativeGptImageQuota.successfulCount} + 1`, activePlanId: null })
              .where(and(eq(mysqlNativeGptImageQuota.id, 1), eq(mysqlNativeGptImageQuota.activePlanId, planId)));
            if (quota.affectedRows !== 1) throw rejected;
          } else if (status === "FAILED" || status === "CANCELLED") {
            await tx.update(mysqlNativeGptImageQuota).set({ activePlanId: null })
              .where(and(eq(mysqlNativeGptImageQuota.id, 1), eq(mysqlNativeGptImageQuota.activePlanId, planId)));
            if (status === "CANCELLED") await tx.update(mysqlNativeGptImageApproval).set({ revokedAt: now })
              .where(and(eq(mysqlNativeGptImageApproval.planId, planId), isNull(mysqlNativeGptImageApproval.consumedAt), isNull(mysqlNativeGptImageApproval.revokedAt)));
          }
          const [changed] = await tx.update(mysqlNativeGptImagePlan).set({ status, updatedAt: now,
            ...(details.upstreamTaskId ? { upstreamTaskId: details.upstreamTaskId } : {}), ...(details.outputPath ? { outputPath: details.outputPath } : {}) })
            .where(eq(mysqlNativeGptImagePlan.planId, planId));
          if (changed.affectedRows !== 1) throw rejected;
          return true;
        });
      } catch (error) { if (error === rejected) return false; throw error; }
    },
    async retryFailedNativeGptImagePlan(planId, bindingHash, upstreamTaskId, now) {
      const rejected = Symbol("retryRejected");
      try {
        return await db.transaction(async tx => {
          const [current] = await tx.select().from(mysqlNativeGptImagePlan).where(eq(mysqlNativeGptImagePlan.planId, planId)).limit(1).for("update");
          const [quota] = await tx.select().from(mysqlNativeGptImageQuota).where(eq(mysqlNativeGptImageQuota.id, 1)).limit(1).for("update");
          if (!current || current.status !== "FAILED" || current.payload.bindingHash !== bindingHash
            || current.upstreamTaskId !== upstreamTaskId || current.outputPath || quota?.activePlanId) throw rejected;
          const [changed] = await tx.update(mysqlNativeGptImagePlan).set({ status: "PREPARED", upstreamTaskId: null, outputPath: null, updatedAt: now })
            .where(and(eq(mysqlNativeGptImagePlan.planId, planId), eq(mysqlNativeGptImagePlan.status, "FAILED")));
          if (changed.affectedRows !== 1) throw rejected;
          return true;
        });
      } catch (error) { if (error === rejected) return false; throw error; }
    },
    async getNativeGptImageQuota() {
      const value = (await db.select().from(mysqlNativeGptImageQuota).where(eq(mysqlNativeGptImageQuota.id, 1)).limit(1))[0];
      if (!value) throw new Error("原生图片全局限额记录缺失");
      return { successfulCount: value.successfulCount, activePlanId: value.activePlanId };
    },
    async close() { await client.end(); },
  };
}
