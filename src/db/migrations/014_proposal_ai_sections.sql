-- 014_proposal_ai_sections.sql
-- Adds AI-assisted proposal generation data to contract_proposals:
--   custom_sections: dynamic user/AI-proposed {heading, content} sections beyond the fixed seven.
--   section_tables:  structured table rows ({phases: [...], payments: [...]}) rendered as PDF tables.

ALTER TABLE contract_proposals
  ADD COLUMN IF NOT EXISTS custom_sections JSONB NOT NULL DEFAULT '[]';

ALTER TABLE contract_proposals
  ADD COLUMN IF NOT EXISTS section_tables JSONB NOT NULL DEFAULT '{}';
