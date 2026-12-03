-- Provenance (R7): market numbers carry where they came from. Same columns exist on the SQLite side (lib/schema/provenance.js).
SET search_path = app, facts, cache, public;

ALTER TABLE app.positions ADD COLUMN source text COLLATE "C", ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'));
ALTER TABLE app.pitches ADD COLUMN source text COLLATE "C", ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'));
ALTER TABLE app.research_notes ADD COLUMN source text COLLATE "C", ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'));
ALTER TABLE app.nav_history ADD COLUMN source text COLLATE "C", ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'));
ALTER TABLE app.dividends ADD COLUMN source text COLLATE "C", ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'));
ALTER TABLE app.paper_trades ADD COLUMN source text COLLATE "C", ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'));
ALTER TABLE app.paper_seasons ADD COLUMN source text COLLATE "C", ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'));
ALTER TABLE app.thesis_catalysts ADD COLUMN source text COLLATE "C", ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'));
ALTER TABLE facts.thirteenf_filings ADD COLUMN source text COLLATE "C" DEFAULT 'sec_13f', ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'redistributable' CHECK (license IN ('internal','redistributable'));
ALTER TABLE facts.thirteenf_filers ADD COLUMN source text COLLATE "C" DEFAULT 'sec_13f', ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'redistributable' CHECK (license IN ('internal','redistributable'));
ALTER TABLE facts.thirteenf_positions ADD COLUMN source text COLLATE "C" DEFAULT 'sec_13f', ADD COLUMN as_of text COLLATE "C", ADD COLUMN license text COLLATE "C" NOT NULL DEFAULT 'redistributable' CHECK (license IN ('internal','redistributable'));
