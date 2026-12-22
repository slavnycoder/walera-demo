-- Runs once, when the database is created.
CREATE ROLE app LOGIN CREATEDB PASSWORD 'app';      -- CREATEDB: pytest makes its own database
GRANT pg_signal_backend TO app;                     -- "Cut the link" ends Walera's connection
ALTER DATABASE station OWNER TO app;
CREATE ROLE walera LOGIN REPLICATION PASSWORD 'walera';  -- reads the log, not the tables
