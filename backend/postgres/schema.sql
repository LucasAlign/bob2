-- Run once through a trusted migration administrator in a NEW Bob database.
-- Login roles are provisioned separately and inherit exactly one group.
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='bob_api') THEN CREATE ROLE bob_api NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='bob_worker') THEN CREATE ROLE bob_worker NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS bob;
REVOKE ALL ON SCHEMA bob FROM PUBLIC;
GRANT USAGE ON SCHEMA bob TO bob_api,bob_worker;
CREATE TABLE IF NOT EXISTS bob.schema_version(version integer PRIMARY KEY);
INSERT INTO bob.schema_version VALUES(2) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS bob.policy(
  id integer PRIMARY KEY CHECK(id=1), enabled boolean NOT NULL DEFAULT false,
  chat_credits integer NOT NULL CHECK(chat_credits BETWEEN 1 AND 10000),
  research_credits integer NOT NULL CHECK(research_credits BETWEEN chat_credits AND 100000),
  call_micros bigint NOT NULL CHECK(call_micros BETWEEN 1 AND 1000000000),
  research_micros bigint NOT NULL CHECK(research_micros BETWEEN call_micros AND 1000000000),
  daily_cap_micros bigint NOT NULL CHECK(daily_cap_micros BETWEEN 0 AND 1000000000000)
);
-- Deny compute until the operator knowingly configures conservative upper
-- bounds and a daily budget. Values below are disabled placeholders, not prices.
INSERT INTO bob.policy VALUES(1,false,1,5,1,1,0) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS bob.budget(day date PRIMARY KEY, committed_micros bigint NOT NULL DEFAULT 0 CHECK(committed_micros>=0));
CREATE TABLE IF NOT EXISTS bob.capacity(id integer PRIMARY KEY CHECK(id=1),active_jobs integer NOT NULL CHECK(active_jobs BETWEEN 0 AND 1000));
INSERT INTO bob.capacity VALUES(1,0) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS bob.workers(id text PRIMARY KEY, last_seen bigint NOT NULL, model_configured boolean NOT NULL, research boolean NOT NULL, browse boolean NOT NULL);
CREATE TABLE IF NOT EXISTS bob.owners(owner text PRIMARY KEY, tenant text NOT NULL, person text NOT NULL, UNIQUE(tenant,person));
CREATE TABLE IF NOT EXISTS bob.entitlements(
  owner text PRIMARY KEY REFERENCES bob.owners(owner), active boolean NOT NULL,
  period_start bigint NOT NULL, period_end bigint NOT NULL, credit_limit integer NOT NULL CHECK(credit_limit>=0),
  revision bigint NOT NULL, valid_until bigint NOT NULL, updated bigint NOT NULL, CHECK(period_end>period_start)
);
CREATE TABLE IF NOT EXISTS bob.usage(
  owner text NOT NULL REFERENCES bob.owners(owner), period_start bigint NOT NULL,
  used integer NOT NULL DEFAULT 0 CHECK(used>=0), reserved integer NOT NULL DEFAULT 0 CHECK(reserved>=0),
  committed_micros bigint NOT NULL DEFAULT 0 CHECK(committed_micros>=0), PRIMARY KEY(owner,period_start)
);
-- Additive upgrade for pre-enrollment v1 databases. Never silently zero an
-- occupied pilot's historical spend; see the migration runbook.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='bob' AND table_name='usage' AND column_name='committed_micros') THEN
    PERFORM set_config('row_security','off',true);
    IF EXISTS(SELECT 1 FROM bob.usage WHERE used>0 OR reserved>0) THEN
      RAISE EXCEPTION 'Existing paid usage requires audited cost-ledger migration before enabling v2';
    END IF;
    PERFORM set_config('row_security','on',true);
  END IF;
END $$;
ALTER TABLE bob.usage ADD COLUMN IF NOT EXISTS committed_micros bigint NOT NULL DEFAULT 0 CHECK(committed_micros>=0);
CREATE TABLE IF NOT EXISTS bob.agents(
  owner text NOT NULL REFERENCES bob.owners(owner), id text NOT NULL, name text NOT NULL, instructions text NOT NULL, enabled boolean NOT NULL,
  created bigint NOT NULL, PRIMARY KEY(owner,id)
);
CREATE TABLE IF NOT EXISTS bob.memory(
  owner text NOT NULL, id text NOT NULL, agent text NOT NULL, content text NOT NULL, created bigint NOT NULL,
  PRIMARY KEY(owner,id), FOREIGN KEY(owner,agent) REFERENCES bob.agents(owner,id)
);
CREATE TABLE IF NOT EXISTS bob.conversations(
  owner text NOT NULL, id text NOT NULL, agent text NOT NULL,title text NOT NULL,created bigint NOT NULL,updated bigint NOT NULL,
  PRIMARY KEY(owner,id), FOREIGN KEY(owner,agent) REFERENCES bob.agents(owner,id)
);
CREATE TABLE IF NOT EXISTS bob.files(
  owner text NOT NULL,id text NOT NULL,conversation text NOT NULL,name text NOT NULL,content text NOT NULL,bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 24000),
  created bigint NOT NULL,PRIMARY KEY(owner,id),FOREIGN KEY(owner,conversation) REFERENCES bob.conversations(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bob.jobs(
  owner text NOT NULL,id text NOT NULL,conversation text NOT NULL,agent text NOT NULL,mode text NOT NULL CHECK(mode IN('chat','delegate','research','browse')),
  request text NOT NULL,status text NOT NULL CHECK(status IN('queued','planning','running','synthesizing','completed','failed','canceled')),
  request_key text NOT NULL,fingerprint text NOT NULL,period_start bigint NOT NULL,reserved_remaining integer NOT NULL CHECK(reserved_remaining>=0),
  credits_per_call integer NOT NULL CHECK(credits_per_call>0),cost_floor_micros bigint NOT NULL CHECK(cost_floor_micros>0),
  created bigint NOT NULL,updated bigint NOT NULL,result text,error text,routine text,lease_token text,lease_until bigint,
  PRIMARY KEY(owner,id),UNIQUE(owner,request_key),FOREIGN KEY(owner,conversation) REFERENCES bob.conversations(owner,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bob_jobs_queue ON bob.jobs(status,created);
CREATE INDEX IF NOT EXISTS bob_jobs_lease ON bob.jobs(lease_until) WHERE lease_token IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bob_one_turn ON bob.jobs(owner,conversation) WHERE status IN('queued','planning','running','synthesizing');
CREATE TABLE IF NOT EXISTS bob.messages(
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,owner text NOT NULL,conversation text NOT NULL,role text NOT NULL,
  content text NOT NULL,job text,created bigint NOT NULL,FOREIGN KEY(owner,conversation) REFERENCES bob.conversations(owner,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bob_messages_thread ON bob.messages(owner,conversation,seq);
CREATE TABLE IF NOT EXISTS bob.steps(
  owner text NOT NULL,id text NOT NULL,job text NOT NULL,agent text NOT NULL,name text NOT NULL,assignment text NOT NULL,status text NOT NULL,result text,error text,
  PRIMARY KEY(owner,id),UNIQUE(owner,job,agent),FOREIGN KEY(owner,job) REFERENCES bob.jobs(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bob.activity(
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,owner text NOT NULL,job text NOT NULL,event text NOT NULL,detail jsonb NOT NULL,created bigint NOT NULL,
  FOREIGN KEY(owner,job) REFERENCES bob.jobs(owner,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bob_activity_job ON bob.activity(owner,job,seq);
CREATE TABLE IF NOT EXISTS bob.model_calls(
  owner text NOT NULL,id text NOT NULL,job text NOT NULL,stage text NOT NULL,credits integer NOT NULL,committed_micros bigint NOT NULL,
  provider text,model text,input_tokens integer,output_tokens integer,status text NOT NULL,created bigint NOT NULL,
  PRIMARY KEY(owner,id),FOREIGN KEY(owner,job) REFERENCES bob.jobs(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bob.research_sources(
  owner text NOT NULL,job text NOT NULL,citations jsonb NOT NULL,PRIMARY KEY(owner,job),FOREIGN KEY(owner,job) REFERENCES bob.jobs(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bob.routines(
  owner text NOT NULL,id text NOT NULL,conversation text NOT NULL,name text NOT NULL,prompt text NOT NULL,
  mode text NOT NULL CHECK(mode IN('chat','delegate')),hours integer NOT NULL CHECK(hours IN(1,6,24,168)),enabled boolean NOT NULL,next bigint NOT NULL,last_error text,
  PRIMARY KEY(owner,id),FOREIGN KEY(owner,conversation) REFERENCES bob.conversations(owner,id) ON DELETE CASCADE
);
-- API reads/writes are fenced by a transaction-local verified owner, even if
-- a query accidentally omits its application-level owner predicate. Worker
-- access is explicit and only granted to the separate trusted process role.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['owners','entitlements','usage','agents','memory','conversations','files','jobs','messages','steps','activity','model_calls','research_sources','routines'] LOOP
    EXECUTE format('ALTER TABLE bob.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE bob.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS api_owner ON bob.%I',t);
    EXECUTE format('CREATE POLICY api_owner ON bob.%I TO bob_api USING (owner=current_setting(''bob.owner'',true)) WITH CHECK (owner=current_setting(''bob.owner'',true))',t);
    EXECUTE format('DROP POLICY IF EXISTS worker_scope ON bob.%I',t);
    EXECUTE format('CREATE POLICY worker_scope ON bob.%I TO bob_worker USING (true) WITH CHECK (true)',t);
    EXECUTE format('REVOKE ALL ON bob.%I FROM PUBLIC',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON bob.%I TO bob_api,bob_worker',t);
  END LOOP;
END $$;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA bob TO bob_api,bob_worker;
GRANT SELECT ON bob.schema_version,bob.policy TO bob_api,bob_worker;
GRANT SELECT,UPDATE ON bob.capacity TO bob_api,bob_worker;
GRANT SELECT ON bob.workers TO bob_api,bob_worker;
GRANT INSERT,UPDATE,DELETE ON bob.workers TO bob_worker;
GRANT SELECT,INSERT,UPDATE ON bob.budget TO bob_worker;
COMMIT;

