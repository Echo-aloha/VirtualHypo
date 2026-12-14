-- Only for a NEW, private maintenance audit file, never the task or receipt store.
BEGIN IMMEDIATE;
CREATE TABLE decisions(at_ms INTEGER NOT NULL, boot TEXT NOT NULL, grant_id TEXT,
  request_id TEXT, operation TEXT, reason TEXT NOT NULL) STRICT;
CREATE UNIQUE INDEX grant_once ON decisions(grant_id) WHERE reason='ALLOW';
CREATE UNIQUE INDEX request_once ON decisions(request_id) WHERE reason='ALLOW';
COMMIT;
