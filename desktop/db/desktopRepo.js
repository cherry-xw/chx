const { nanoid } = require('nanoid');

function toProfileDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    label: row.label,
    host: row.host,
    port: Number(row.port),
    username: row.username,
    rememberHostKey: row.remember_host_key === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  };
}

function toHostTrustDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    host: row.canonical_host,
    port: Number(row.port),
    algorithm: row.key_algorithm,
    fingerprint: row.fingerprint,
    trustedAt: Number(row.trusted_at)
  };
}

function safeParseJson(str, fallback = null) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function toOperationDto(row) {
  if (!row) return null;
  const progress = safeParseJson(row.progress_json, null);
  const result = safeParseJson(row.result_json, null);
  const error = row.error_code
    ? {
        code: row.error_code,
        message: row.error_message || row.error_code
      }
    : null;
  return {
    operationId: row.id,
    kind: row.kind,
    connectionId: row.connection_id,
    state: row.state,
    seq: Number(row.seq),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    cancellable: Boolean(row.cancellable),
    progress,
    result,
    error,
    cleanupPending: row.cleanup_pending ? true : null
  };
}

function createDesktopRepository(db, { taskRetentionMs = 86400000 } = {}) {
  const listProfilesStmt = db.prepare(`
    SELECT * FROM connection_profiles
    WHERE user_id = ?
    ORDER BY updated_at DESC, created_at DESC
  `);
  const getProfileStmt = db.prepare(`
    SELECT * FROM connection_profiles
    WHERE id = ? AND user_id = ?
  `);
  const insertProfileStmt = db.prepare(`
    INSERT INTO connection_profiles (id, user_id, label, host, port, username, remember_host_key, created_at, updated_at)
    VALUES (@id, @user_id, @label, @host, @port, @username, @remember_host_key, @created_at, @updated_at)
  `);
  const updateProfileStmt = db.prepare(`
    UPDATE connection_profiles
    SET label = @label,
        host = @host,
        port = @port,
        username = @username,
        remember_host_key = @remember_host_key,
        updated_at = @updated_at
    WHERE id = @id AND user_id = @user_id
  `);
  const deleteProfileStmt = db.prepare(`
    DELETE FROM connection_profiles
    WHERE id = ? AND user_id = ?
  `);

  const listHostTrustByHostPortStmt = db.prepare(`
    SELECT * FROM host_trust
    WHERE user_id = ? AND canonical_host = ? AND port = ?
    ORDER BY trusted_at DESC
  `);
  const listAllHostTrustStmt = db.prepare(`
    SELECT * FROM host_trust
    WHERE user_id = ?
    ORDER BY trusted_at DESC
  `);
  const getHostTrustByIdStmt = db.prepare(`
    SELECT * FROM host_trust
    WHERE id = ? AND user_id = ?
  `);
  const insertHostTrustStmt = db.prepare(`
    INSERT INTO host_trust (id, user_id, canonical_host, port, key_algorithm, fingerprint, trusted_at)
    VALUES (@id, @user_id, @canonical_host, @port, @key_algorithm, @fingerprint, @trusted_at)
  `);
  const deleteHostTrustStmt = db.prepare(`
    DELETE FROM host_trust
    WHERE id = ? AND user_id = ?
  `);

  const insertOperationStmt = db.prepare(`
    INSERT INTO operations (
      id, owner_user_id, site_session_id, desktop_id, connection_id, target_identity,
      kind, state, seq, cancellable, progress_json, result_json, error_code, error_message,
      cleanup_pending, metadata_json, created_at, updated_at
    ) VALUES (
      @id, @owner_user_id, @site_session_id, @desktop_id, @connection_id, @target_identity,
      @kind, @state, @seq, @cancellable, @progress_json, @result_json, @error_code, @error_message,
      @cleanup_pending, @metadata_json, @created_at, @updated_at
    )
  `);
  const selectOperationStmt = db.prepare(`
    SELECT * FROM operations WHERE id = ?
  `);
  const unresolvedNetworkOperationStmt = db.prepare(`
    SELECT id FROM operations
    WHERE target_identity = ?
      AND kind IN ('network.connect', 'network.set-enabled', 'network.disconnect')
      AND state IN ('queued', 'running', 'awaiting-user', 'unknown')
      AND COALESCE(json_extract(metadata_json, '$.manuallyResolved'), 0) != 1
    ORDER BY created_at DESC LIMIT 1
  `);
  const updateOperationStmt = db.prepare(`
    UPDATE operations
    SET state = @state,
        seq = @seq,
        cancellable = @cancellable,
        progress_json = @progress_json,
        result_json = @result_json,
        error_code = @error_code,
        error_message = @error_message,
        cleanup_pending = @cleanup_pending,
        metadata_json = @metadata_json,
        updated_at = @updated_at
    WHERE id = @id
  `);
  const listOperationsByDesktopStmt = db.prepare(`
    SELECT * FROM operations
    WHERE owner_user_id = ? AND desktop_id = ?
    ORDER BY created_at DESC, id DESC
  `);
  const listOperationsByConnectionStmt = db.prepare(`
    SELECT * FROM operations
    WHERE owner_user_id = ? AND desktop_id = ? AND connection_id = ?
    ORDER BY created_at DESC, id DESC
  `);
  const markActiveOperationsOnRestartStmt = db.prepare(`
    UPDATE operations
    SET state = CASE
          WHEN state IN ('committing', 'verifying', 'awaiting-user')
            OR kind IN ('network.connect', 'network.set-enabled', 'network.disconnect',
              'bluetooth.pair', 'bluetooth.connect', 'bluetooth.disconnect', 'bluetooth.set-enabled',
              'audio.set-volume', 'audio.set-mute') THEN 'unknown'
          ELSE 'interrupted'
        END,
        cancellable = 0,
        seq = seq + 1,
        error_code = COALESCE(error_code, 'SERVICE_RESTARTED'),
        error_message = COALESCE(error_message, '桌面服务重启，操作未继续自动执行'),
        updated_at = ?
    WHERE state IN ('queued', 'running', 'transferring', 'awaiting-user', 'verifying', 'committing')
  `);
  const cleanupOldOperationsStmt = db.prepare(`
    DELETE FROM operations
    WHERE state IN ('succeeded', 'sent-to-browser', 'failed', 'cancelled', 'interrupted', 'unknown')
      AND NOT (state = 'unknown' AND kind IN ('network.connect', 'network.set-enabled', 'network.disconnect'))
      AND cleanup_pending = 0
      AND updated_at <= ?
  `);

  const insertTempFileStmt = db.prepare(`
    INSERT INTO temporary_files (
      id, operation_id, owner_user_id, target_identity, remote_temp_path, expected_owner, created_at, cleanup_state
    ) VALUES (
      @id, @operation_id, @owner_user_id, @target_identity, @remote_temp_path, @expected_owner, @created_at, @cleanup_state
    )
  `);
  const updateTempFileStateStmt = db.prepare(`
    UPDATE temporary_files
    SET cleanup_state = @cleanup_state
    WHERE operation_id = @operation_id AND remote_temp_path = @remote_temp_path
  `);
  const listPendingTempFilesStmt = db.prepare(`
    SELECT * FROM temporary_files
    WHERE owner_user_id = ? AND target_identity = ? AND cleanup_state = 'pending'
    ORDER BY created_at ASC
  `);

  const selectIdempotencyStmt = db.prepare(`
    SELECT * FROM idempotency_records WHERE scope_key = ?
  `);
  const insertIdempotencyStmt = db.prepare(`
    INSERT INTO idempotency_records (
      scope_key, owner_user_id, site_session_id, desktop_id, method, route_key,
      idempotency_key, payload_digest, http_status, response_json, created_at, expires_at
    ) VALUES (
      @scope_key, @owner_user_id, @site_session_id, @desktop_id, @method, @route_key,
      @idempotency_key, @payload_digest, @http_status, @response_json, @created_at, @expires_at
    )
    ON CONFLICT(scope_key) DO UPDATE SET
      http_status = excluded.http_status,
      response_json = excluded.response_json,
      expires_at = excluded.expires_at
  `);
  const cleanupExpiredIdempotencyStmt = db.prepare(`
    DELETE FROM idempotency_records WHERE expires_at <= ?
  `);

  const saveHostTrustTx = db.transaction(
    ({ userId, canonicalHost, port, algorithm, fingerprint, rememberHostKey = true }) => {
      const existingList = listHostTrustByHostPortStmt.all(userId, canonicalHost, port);
      if (existingList.length > 0) {
        const matched = existingList.find(
          (row) => row.key_algorithm === algorithm && row.fingerprint === fingerprint
        );
        if (matched) {
          return { status: 'matched', record: toHostTrustDto(matched) };
        }
        return {
          status: 'conflict',
          existing: existingList.map(toHostTrustDto)
        };
      }
      if (!rememberHostKey) return { status: 'ephemeral' };
      const now = Date.now();
      const id = `ht_${nanoid(16)}`;
      insertHostTrustStmt.run({
        id,
        user_id: userId,
        canonical_host: canonicalHost,
        port,
        key_algorithm: algorithm,
        fingerprint,
        trusted_at: now
      });
      return {
        status: 'created',
        record: toHostTrustDto(getHostTrustByIdStmt.get(id, userId))
      };
    }
  );

  // Mark any leftover non-terminal operations from previous process run
  markActiveOperationsOnRestartStmt.run(Date.now());

  const guestTrust = new Map();
  const deleteOwnerTrustStmt = db.prepare('DELETE FROM host_trust WHERE user_id = ?');
  return {
    clearLocalTrust(userId) {
      if (typeof userId !== 'string' || !/^local:[A-Za-z0-9_-]{1,128}$/.test(userId)) throw new TypeError('local trust cleanup requires a local owner');
      return deleteOwnerTrustStmt.run(userId).changes;
    },
    clearGuestTrust(userId) { guestTrust.delete(userId); },
    toOperationDto,
    listProfiles(userId) {
      return listProfilesStmt.all(userId).map(toProfileDto);
    },
    getProfile(userId, profileId) {
      return toProfileDto(getProfileStmt.get(profileId, userId));
    },
    createProfile(userId, { label, host, port, username, rememberHostKey = true }) {
      const now = Date.now();
      const id = `prf_${nanoid(16)}`;
      insertProfileStmt.run({
        id,
        user_id: userId,
        label,
        host,
        port,
        username,
        remember_host_key: rememberHostKey ? 1 : 0,
        created_at: now,
        updated_at: now
      });
      return toProfileDto(getProfileStmt.get(id, userId));
    },
    updateProfile(userId, profileId, { label, host, port, username, rememberHostKey }) {
      const existing = getProfileStmt.get(profileId, userId);
      if (!existing) return null;
      const now = Date.now();
      updateProfileStmt.run({
        id: profileId,
        user_id: userId,
        label,
        host,
        port,
        username,
        remember_host_key: rememberHostKey === undefined ? existing.remember_host_key : rememberHostKey ? 1 : 0,
        updated_at: now
      });
      return toProfileDto(getProfileStmt.get(profileId, userId));
    },
    deleteProfile(userId, profileId) {
      deleteProfileStmt.run(profileId, userId);
      return { deleted: true };
    },

    listHostTrust(userId, { host, port } = {}) {
      if (userId.startsWith('guest:')) return (guestTrust.get(userId) || []).filter((row) => !host || (row.host === host && row.port === port)).map((row) => ({ ...row }));
      if (host && port) {
        return listHostTrustByHostPortStmt.all(userId, host, port).map(toHostTrustDto);
      }
      return listAllHostTrustStmt.all(userId).map(toHostTrustDto);
    },
    getHostTrustById(userId, id) {
      if (userId.startsWith('guest:')) return (guestTrust.get(userId) || []).find((row) => row.id === id) || null;
      return toHostTrustDto(getHostTrustByIdStmt.get(id, userId));
    },
    saveTrustedHost(params) {
      if (params.userId.startsWith('guest:')) {
        const records = guestTrust.get(params.userId) || [];
        const existing = records.filter((row) => row.host === params.canonicalHost && row.port === params.port);
        if (existing.length) return existing.some((row) => row.algorithm === params.algorithm && row.fingerprint === params.fingerprint)
          ? { status: 'matched' } : { status: 'conflict', existing };
        if (params.rememberHostKey === false) return { status: 'ephemeral' };
        const record = { id: `ht_${nanoid(16)}`, host: params.canonicalHost, port: params.port, algorithm: params.algorithm, fingerprint: params.fingerprint, trustedAt: Date.now() };
        guestTrust.set(params.userId, [...records, record]);
        return { status: 'created', record };
      }
      return saveHostTrustTx(params);
    },
    deleteHostTrust(userId, id) {
      if (userId.startsWith('guest:')) {
        const records = guestTrust.get(userId) || [];
        guestTrust.set(userId, records.filter((row) => row.id !== id));
        return records.some((row) => row.id === id);
      }
      const info = deleteHostTrustStmt.run(id, userId);
      return info.changes > 0;
    },

    createOperation({
      id = `op_${nanoid(16)}`,
      ownerUserId,
      siteSessionId,
      desktopId,
      connectionId,
      targetIdentity,
      kind,
      state = 'queued',
      cancellable = true,
      progress = null,
      result = null,
      errorCode = null,
      errorMessage = null,
      cleanupPending = false,
      metadata = null
    }) {
      const now = Date.now();
      insertOperationStmt.run({
        id,
        owner_user_id: ownerUserId,
        site_session_id: siteSessionId,
        desktop_id: desktopId,
        connection_id: connectionId,
        target_identity: targetIdentity,
        kind,
        state,
        seq: 1,
        cancellable: cancellable ? 1 : 0,
        progress_json: progress ? JSON.stringify(progress) : null,
        result_json: result ? JSON.stringify(result) : null,
        error_code: errorCode,
        error_message: errorMessage,
        cleanup_pending: cleanupPending ? 1 : 0,
        metadata_json: metadata ? JSON.stringify(metadata) : null,
        created_at: now,
        updated_at: now
      });
      return this.getOperationRaw(id);
    },
    getOperationRaw(id) {
      const row = selectOperationStmt.get(id);
      if (!row) return null;
      return {
        ...row,
        progress: safeParseJson(row.progress_json, null),
        result: safeParseJson(row.result_json, null),
        metadata: safeParseJson(row.metadata_json, null),
        dto: toOperationDto(row)
      };
    },
    findUnresolvedNetworkOperation(targetIdentity) {
      return unresolvedNetworkOperationStmt.get(targetIdentity) || null;
    },
    updateOperation(id, patch) {
      const current = selectOperationStmt.get(id);
      if (!current) return null;
      const now = Date.now();
      const nextSeq = Number(current.seq) + 1;
      const nextState = patch.state !== undefined ? patch.state : current.state;
      const nextCancellable =
        patch.cancellable !== undefined ? (patch.cancellable ? 1 : 0) : current.cancellable;
      const nextProgressJson =
        patch.progress !== undefined
          ? patch.progress
            ? JSON.stringify(patch.progress)
            : null
          : current.progress_json;
      const nextResultJson =
        patch.result !== undefined
          ? patch.result
            ? JSON.stringify(patch.result)
            : null
          : current.result_json;
      const nextErrorCode =
        patch.errorCode !== undefined ? patch.errorCode : current.error_code;
      const nextErrorMessage =
        patch.errorMessage !== undefined ? patch.errorMessage : current.error_message;
      const nextCleanupPending =
        patch.cleanupPending !== undefined
          ? patch.cleanupPending
            ? 1
            : 0
          : current.cleanup_pending;
      const nextMetadataJson =
        patch.metadata !== undefined
          ? patch.metadata
            ? JSON.stringify(patch.metadata)
            : null
          : current.metadata_json;

      updateOperationStmt.run({
        id,
        state: nextState,
        seq: nextSeq,
        cancellable: nextCancellable,
        progress_json: nextProgressJson,
        result_json: nextResultJson,
        error_code: nextErrorCode,
        error_message: nextErrorMessage,
        cleanup_pending: nextCleanupPending,
        metadata_json: nextMetadataJson,
        updated_at: now
      });
      return this.getOperationRaw(id);
    },
    listOperations({ ownerUserId, desktopId, connectionId = null, cursor = null, limit = 50 }) {
      const now = Date.now();
      cleanupOldOperationsStmt.run(now - taskRetentionMs);
      const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
      const rows = connectionId
        ? listOperationsByConnectionStmt.all(ownerUserId, desktopId, connectionId)
        : listOperationsByDesktopStmt.all(ownerUserId, desktopId);
      let startIdx = 0;
      if (cursor) {
        const idx = rows.findIndex((r) => r.id === cursor);
        if (idx !== -1) {
          startIdx = idx + 1;
        }
      }
      const slice = rows.slice(startIdx, startIdx + safeLimit);
      const nextCursor =
        startIdx + safeLimit < rows.length && slice.length > 0
          ? slice[slice.length - 1].id
          : null;
      return {
        items: slice.map(toOperationDto),
        nextCursor
      };
    },

    registerTemporaryFile({
      operationId,
      ownerUserId,
      targetIdentity,
      remoteTempPath,
      expectedOwner
    }) {
      const id = `tmp_${nanoid(16)}`;
      insertTempFileStmt.run({
        id,
        operation_id: operationId,
        owner_user_id: ownerUserId,
        target_identity: targetIdentity,
        remote_temp_path: remoteTempPath,
        expected_owner: expectedOwner,
        created_at: Date.now(),
        cleanup_state: 'pending'
      });
      return id;
    },
    markTemporaryFileCleaned({ operationId, remoteTempPath, state = 'cleaned' }) {
      updateTempFileStateStmt.run({
        operation_id: operationId,
        remote_temp_path: remoteTempPath,
        cleanup_state: state
      });
    },
    listPendingTemporaryFiles({ ownerUserId, targetIdentity }) {
      return listPendingTempFilesStmt.all(ownerUserId, targetIdentity);
    },

    getIdempotencyRecord(scopeKey) {
      const now = Date.now();
      cleanupExpiredIdempotencyStmt.run(now);
      const row = selectIdempotencyStmt.get(scopeKey);
      if (!row || row.expires_at <= now) return null;
      return {
        ...row,
        response: safeParseJson(row.response_json, null)
      };
    },
    saveIdempotencyRecord({
      scopeKey,
      ownerUserId,
      siteSessionId,
      desktopId = null,
      method,
      routeKey,
      idempotencyKey,
      payloadDigest,
      httpStatus,
      response,
      ttlMs = taskRetentionMs
    }) {
      const now = Date.now();
      insertIdempotencyStmt.run({
        scope_key: scopeKey,
        owner_user_id: ownerUserId,
        site_session_id: siteSessionId,
        desktop_id: desktopId,
        method,
        route_key: routeKey,
        idempotency_key: idempotencyKey,
        payload_digest: payloadDigest,
        http_status: httpStatus,
        response_json: JSON.stringify(response),
        created_at: now,
        expires_at: now + ttlMs
      });
    }
  };
}

module.exports = {
  createDesktopRepository,
  toProfileDto,
  toHostTrustDto,
  toOperationDto
};
