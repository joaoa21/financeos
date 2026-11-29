// Onde os dados ficam guardados: uma linha por conta, com todos os meses num JSON.
//
// Cada linha tem um número de versão. Quem salva diz em qual versão se baseou;
// se outra aba ou outro aparelho salvou antes, a versão não bate e nada é
// sobrescrito (a API responde 409 e o site carrega a versão mais nova).
//
// Versões anteriores (user_state_history): antes de sobrescrever, a versão que estava
// no banco é copiada para o histórico, no máximo uma vez a cada 6 horas (ou sempre,
// quando o site pede um "ponto de restauração" antes de algo grande, como importar
// um arquivo ou limpar um mês). Também antes de "Apagar todos os dados". Cada cópia
// fica 30 dias e some sozinha depois.
//
// Chaves de integração (integration_keys): acesso só de leitura para um programa de
// confiança do dono (veja integration.js). O banco guarda apenas o hash (SHA-256) da
// chave, nunca a chave; revogar preenche revoked_at e a chave deixa de valer na hora.
// Cada chave só lê, a não ser que o dono ligue can_write (lançar e alterar despesas e
// rendas). Essas escritas passam por mutate(): travam a linha da conta, aplicam a mudança
// sobre a versão mais recente e sobem a versão, como um salvamento do site.

const SNAPSHOT_EVERY = '6 hours';
const KEEP = '30 days';
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const SNAPSHOT_EVERY_MS = 6 * 60 * 60 * 1000;
const HISTORY_LIMIT = 60;
const KEYS_LIMIT = 50;

/** Cria as tabelas (ou acrescenta as colunas novas) ao ligar a API. */
export async function migrate(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_state (
      id          SERIAL PRIMARY KEY,
      user_id     TEXT NOT NULL UNIQUE,
      data        JSONB NOT NULL DEFAULT '{}',
      created_at  TIMESTAMPTZ DEFAULT NOW(),
      updated_at  TIMESTAMPTZ DEFAULT NOW()
    );
    ALTER TABLE user_state ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
    CREATE TABLE IF NOT EXISTS user_state_history (
      id        SERIAL PRIMARY KEY,
      user_id   TEXT NOT NULL,
      data      JSONB NOT NULL,
      version   INTEGER NOT NULL,
      saved_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS user_state_history_user ON user_state_history (user_id, saved_at DESC);
    CREATE TABLE IF NOT EXISTS integration_keys (
      id            SERIAL PRIMARY KEY,
      user_id       TEXT NOT NULL,
      name          TEXT NOT NULL,
      key_hash      TEXT NOT NULL UNIQUE,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_used_at  TIMESTAMPTZ,
      revoked_at    TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS integration_keys_user ON integration_keys (user_id, created_at DESC);
    ALTER TABLE integration_keys ADD COLUMN IF NOT EXISTS can_write BOOLEAN NOT NULL DEFAULT FALSE;
  `);
}

const iso = (value) => new Date(value).toISOString();
const isoOrNull = (value) => (value == null ? null : iso(value));
const keyRow = (row) => ({
  id: row.id,
  name: row.name,
  createdAt: iso(row.created_at),
  lastUsedAt: isoOrNull(row.last_used_at),
  revokedAt: isoOrNull(row.revoked_at),
  podeEscrever: row.can_write === true,
});
const KEY_COLUMNS = 'id, name, created_at, last_used_at, revoked_at, can_write';

/** @param {import('pg').Pool} pool */
export function pgStore(pool) {
  return {
    async get(userId) {
      const { rows } = await pool.query('SELECT data, version, updated_at FROM user_state WHERE user_id = $1', [userId]);
      if (!rows.length) return null;
      return { data: rows[0].data, version: rows[0].version, updatedAt: iso(rows[0].updated_at) };
    },

    /** `checkpoint`: guarda a versão atual no histórico mesmo que a última cópia seja recente. */
    async save(userId, data, baseVersion, checkpoint = false) {
      const json = JSON.stringify(data);
      const { rows } =
        baseVersion === 0
          ? await pool.query(
              `INSERT INTO user_state (user_id, data, version, updated_at) VALUES ($1, $2, 1, NOW())
               ON CONFLICT (user_id) DO NOTHING RETURNING version, updated_at`,
              [userId, json],
            )
          : await pool.query(
              `WITH cur AS (
                 SELECT data, version FROM user_state WHERE user_id = $1 AND version = $3 FOR UPDATE
               ), snap AS (
                 INSERT INTO user_state_history (user_id, data, version)
                 SELECT $1, cur.data, cur.version FROM cur
                 WHERE cur.data <> '{}'::jsonb
                   AND ($4::boolean OR NOT EXISTS (
                     SELECT 1 FROM user_state_history
                     WHERE user_id = $1 AND saved_at > NOW() - INTERVAL '${SNAPSHOT_EVERY}'))
               )
               UPDATE user_state s SET data = $2, version = s.version + 1, updated_at = NOW()
               FROM cur WHERE s.user_id = $1 AND s.version = $3
               RETURNING s.version, s.updated_at`,
              [userId, json, baseVersion, checkpoint],
            );
      if (!rows.length) return { ok: false };
      return { ok: true, version: rows[0].version, updatedAt: iso(rows[0].updated_at) };
    },

    /** "Apagar todos os dados": guarda uma última cópia no histórico (30 dias) e apaga. */
    async remove(userId) {
      const { rowCount } = await pool.query(
        `WITH snap AS (
           INSERT INTO user_state_history (user_id, data, version)
           SELECT user_id, data, version FROM user_state WHERE user_id = $1 AND data <> '{}'::jsonb
         )
         DELETE FROM user_state WHERE user_id = $1`,
        [userId],
      );
      return rowCount > 0;
    },

    /** Conta excluída no Authik (LGPD): apaga tudo, inclusive o histórico. */
    async purge(userId) {
      const state = await pool.query('DELETE FROM user_state WHERE user_id = $1', [userId]);
      const history = await pool.query('DELETE FROM user_state_history WHERE user_id = $1', [userId]);
      const keys = await pool.query('DELETE FROM integration_keys WHERE user_id = $1', [userId]);
      return state.rowCount + history.rowCount + keys.rowCount > 0;
    },

    /** Guarda uma chave nova (só o hash). Devolve null se a conta já tem `max` chaves ativas. */
    async createKey(userId, name, hash, max, canWrite = false) {
      const { rows } = await pool.query(
        `INSERT INTO integration_keys (user_id, name, key_hash, can_write)
         SELECT $1, $2, $3, $5
         WHERE (SELECT count(*) FROM integration_keys WHERE user_id = $1 AND revoked_at IS NULL) < $4
         RETURNING ${KEY_COLUMNS}`,
        [userId, name, hash, max, canWrite],
      );
      return rows.length ? keyRow(rows[0]) : null;
    },

    async listKeys(userId) {
      const { rows } = await pool.query(
        `SELECT ${KEY_COLUMNS} FROM integration_keys WHERE user_id = $1
         ORDER BY (revoked_at IS NOT NULL), created_at DESC, id DESC LIMIT ${KEYS_LIMIT}`,
        [userId],
      );
      return rows.map(keyRow);
    },

    /** Revoga a chave (só da própria conta). Revogar de novo não muda nada. */
    async revokeKey(userId, id) {
      const { rowCount } = await pool.query(
        'UPDATE integration_keys SET revoked_at = COALESCE(revoked_at, NOW()) WHERE user_id = $1 AND id = $2',
        [userId, id],
      );
      return rowCount > 0;
    },

    /** Liga ou desliga a permissão de escrita de uma chave ativa da própria conta. */
    async setKeyWrite(userId, id, canWrite) {
      const { rows } = await pool.query(
        `UPDATE integration_keys SET can_write = $3 WHERE user_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING ${KEY_COLUMNS}`,
        [userId, id, canWrite],
      );
      return rows.length ? keyRow(rows[0]) : null;
    },

    /** Confere a chave pelo hash e anota o último uso. Devolve a conta dona e se pode escrever, ou null se não existe ou foi revogada. */
    async useKey(hash) {
      const { rows } = await pool.query(
        'UPDATE integration_keys SET last_used_at = NOW() WHERE key_hash = $1 AND revoked_at IS NULL RETURNING user_id, can_write',
        [hash],
      );
      return rows.length ? { userId: rows[0].user_id, canWrite: rows[0].can_write === true } : null;
    },

    /**
     * Escrita da integração: `change(data)` recebe os dados MAIS RECENTES da conta e devolve
     * `{ data, result }` (ou lança um erro, e nada é gravado). Tudo numa transação com a
     * linha travada: um salvamento do site ao mesmo tempo espera e depois recebe 409 (e
     * junta as duas versões). A versão de antes vai para o histórico pela mesma regra do
     * site (no máximo a cada 6 horas), ou sempre com `checkpoint`.
     */
    async mutate(userId, change, checkpoint = false) {
      const client = await pool.connect();
      try {
        for (let attempt = 0; ; attempt++) {
          await client.query('BEGIN');
          const current = await client.query('SELECT data, version FROM user_state WHERE user_id = $1 FOR UPDATE', [userId]);
          const exists = current.rows.length > 0;
          const { data, result } = change(exists ? current.rows[0].data : {});
          const json = JSON.stringify(data);
          let saved;
          if (exists) {
            await client.query(
              `INSERT INTO user_state_history (user_id, data, version)
               SELECT $1, $2::jsonb, $3
               WHERE $2::jsonb <> '{}'::jsonb
                 AND ($4::boolean OR NOT EXISTS (
                   SELECT 1 FROM user_state_history
                   WHERE user_id = $1 AND saved_at > NOW() - INTERVAL '${SNAPSHOT_EVERY}'))`,
              [userId, JSON.stringify(current.rows[0].data), current.rows[0].version, checkpoint],
            );
            saved = await client.query(
              'UPDATE user_state SET data = $2, version = version + 1, updated_at = NOW() WHERE user_id = $1 RETURNING version, updated_at',
              [userId, json],
            );
          } else {
            // Conta ainda sem dados: nasce na versão 1, como no primeiro salvamento do site.
            saved = await client.query(
              `INSERT INTO user_state (user_id, data, version, updated_at) VALUES ($1, $2, 1, NOW())
               ON CONFLICT (user_id) DO NOTHING RETURNING version, updated_at`,
              [userId, json],
            );
          }
          if (saved.rows.length) {
            await client.query('COMMIT');
            return { version: saved.rows[0].version, updatedAt: iso(saved.rows[0].updated_at), result };
          }
          // O site criou a linha no mesmo instante: tenta de novo, agora em cima dela.
          await client.query('ROLLBACK');
          if (attempt >= 2) throw new Error('Não foi possível gravar agora.');
        }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },

    async history(userId) {
      const { rows } = await pool.query(
        `SELECT id, version, saved_at, (SELECT count(*) FROM jsonb_object_keys(data))::int AS months
         FROM user_state_history
         WHERE user_id = $1 AND saved_at > NOW() - INTERVAL '${KEEP}'
         ORDER BY saved_at DESC LIMIT ${HISTORY_LIMIT}`,
        [userId],
      );
      return rows.map((row) => ({ id: row.id, version: row.version, savedAt: iso(row.saved_at), months: row.months }));
    },

    async historyItem(userId, id) {
      const { rows } = await pool.query(
        `SELECT id, data, version, saved_at FROM user_state_history
         WHERE user_id = $1 AND id = $2 AND saved_at > NOW() - INTERVAL '${KEEP}'`,
        [userId, id],
      );
      if (!rows.length) return null;
      return { id: rows[0].id, data: rows[0].data, version: rows[0].version, savedAt: iso(rows[0].saved_at) };
    },

    /** Apaga as cópias com mais de 30 dias. */
    async prune() {
      const { rowCount } = await pool.query(`DELETE FROM user_state_history WHERE saved_at < NOW() - INTERVAL '${KEEP}'`);
      return rowCount;
    },

    async list() {
      const { rows } = await pool.query(
        `SELECT user_id, version, updated_at, pg_column_size(data) AS bytes,
                (SELECT count(*) FROM jsonb_object_keys(data)) AS months
         FROM user_state ORDER BY updated_at DESC`,
      );
      return rows;
    },

    async move(fromUserId, toUserId) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const target = await client.query('SELECT data FROM user_state WHERE user_id = $1 FOR UPDATE', [toUserId]);
        if (target.rows.length && Object.keys(target.rows[0].data ?? {}).length) {
          throw new Error('A conta de destino já tem dados. Nada foi alterado.');
        }
        await client.query('DELETE FROM user_state WHERE user_id = $1', [toUserId]);
        const { rowCount } = await client.query(
          'UPDATE user_state SET user_id = $2, version = version + 1, updated_at = NOW() WHERE user_id = $1',
          [fromUserId, toUserId],
        );
        if (!rowCount) throw new Error('Conta de origem não encontrada. Nada foi alterado.');
        await client.query('UPDATE user_state_history SET user_id = $2 WHERE user_id = $1', [fromUserId, toUserId]);
        await client.query('UPDATE integration_keys SET user_id = $2 WHERE user_id = $1', [fromUserId, toUserId]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

/** Mesmo comportamento, só na memória (testes e prévias locais). `now` permite simular o relógio. */
export function memoryStore({ now = () => Date.now() } = {}) {
  const rows = new Map();
  const snaps = [];
  const keys = [];
  let nextId = 1;
  let nextKeyId = 1;
  const stamp = (ms) => (ms == null ? null : new Date(ms).toISOString());
  const keyView = (k) => ({ id: k.id, name: k.name, createdAt: stamp(k.createdAt), lastUsedAt: stamp(k.lastUsedAt), revokedAt: stamp(k.revokedAt), podeEscrever: k.canWrite });
  const isEmpty = (data) => !Object.keys(data ?? {}).length;
  const snapshot = (userId, row) => {
    if (!isEmpty(row.data)) snaps.push({ id: nextId++, userId, data: structuredClone(row.data), version: row.version, savedAt: now() });
  };
  const recent = (userId) => snaps.filter((s) => s.userId === userId && s.savedAt > now() - KEEP_MS);
  return {
    async get(userId) {
      const row = rows.get(userId);
      return row ? structuredClone(row) : null;
    },
    async save(userId, data, baseVersion, checkpoint = false) {
      const current = rows.get(userId);
      if ((current?.version ?? 0) !== baseVersion) return { ok: false };
      if (current && (checkpoint || !recent(userId).some((s) => s.savedAt > now() - SNAPSHOT_EVERY_MS))) snapshot(userId, current);
      const row = { data: structuredClone(data), version: baseVersion + 1, updatedAt: new Date(now()).toISOString() };
      rows.set(userId, row);
      return { ok: true, version: row.version, updatedAt: row.updatedAt };
    },
    async remove(userId) {
      const current = rows.get(userId);
      if (current) snapshot(userId, current);
      return rows.delete(userId);
    },
    async purge(userId) {
      const before = snaps.length;
      for (let i = snaps.length - 1; i >= 0; i--) if (snaps[i].userId === userId) snaps.splice(i, 1);
      const keysBefore = keys.length;
      for (let i = keys.length - 1; i >= 0; i--) if (keys[i].userId === userId) keys.splice(i, 1);
      const hadState = rows.delete(userId);
      return hadState || snaps.length !== before || keys.length !== keysBefore;
    },
    async createKey(userId, name, hash, max, canWrite = false) {
      if (keys.filter((k) => k.userId === userId && k.revokedAt == null).length >= max) return null;
      const key = { id: nextKeyId++, userId, name, hash, createdAt: now(), lastUsedAt: null, revokedAt: null, canWrite };
      keys.push(key);
      return keyView(key);
    },
    async listKeys(userId) {
      return keys
        .filter((k) => k.userId === userId)
        .sort((a, b) => (a.revokedAt != null) - (b.revokedAt != null) || b.createdAt - a.createdAt || b.id - a.id)
        .slice(0, KEYS_LIMIT)
        .map(keyView);
    },
    async revokeKey(userId, id) {
      const key = keys.find((k) => k.userId === userId && k.id === id);
      if (!key) return false;
      key.revokedAt ??= now();
      return true;
    },
    async setKeyWrite(userId, id, canWrite) {
      const key = keys.find((k) => k.userId === userId && k.id === id && k.revokedAt == null);
      if (!key) return null;
      key.canWrite = canWrite;
      return keyView(key);
    },
    async useKey(hash) {
      const key = keys.find((k) => k.hash === hash && k.revokedAt == null);
      if (!key) return null;
      key.lastUsedAt = now();
      return { userId: key.userId, canWrite: key.canWrite };
    },
    async mutate(userId, change, checkpoint = false) {
      const current = rows.get(userId);
      const { data, result } = change(current ? structuredClone(current.data) : {});
      if (current && (checkpoint || !recent(userId).some((s) => s.savedAt > now() - SNAPSHOT_EVERY_MS))) snapshot(userId, current);
      const row = { data: structuredClone(data), version: (current?.version ?? 0) + 1, updatedAt: new Date(now()).toISOString() };
      rows.set(userId, row);
      return { version: row.version, updatedAt: row.updatedAt, result };
    },
    async history(userId) {
      return recent(userId)
        .sort((a, b) => b.savedAt - a.savedAt || b.id - a.id)
        .slice(0, HISTORY_LIMIT)
        .map((s) => ({ id: s.id, version: s.version, savedAt: new Date(s.savedAt).toISOString(), months: Object.keys(s.data).length }));
    },
    async historyItem(userId, id) {
      const s = recent(userId).find((x) => x.id === id);
      return s ? { id: s.id, data: structuredClone(s.data), version: s.version, savedAt: new Date(s.savedAt).toISOString() } : null;
    },
    async prune() {
      const before = snaps.length;
      for (let i = snaps.length - 1; i >= 0; i--) if (snaps[i].savedAt < now() - KEEP_MS) snaps.splice(i, 1);
      return before - snaps.length;
    },
  };
}
