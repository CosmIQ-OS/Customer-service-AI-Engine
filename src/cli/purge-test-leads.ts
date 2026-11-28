import 'dotenv/config';
import { openDatabase } from '../db/database.js';
import { loadConfig, resolveDatabaseTarget } from '../config/index.js';
import { deleteIntake } from '../db/repositories/intake.js';
import { createLog } from '../db/repositories/logs.js';

interface CandidateRow {
  id: number;
  channel: string;
  company_name: string;
  contact_person: string;
  email: string;
  external_user_id: string;
  created_at: string;
}

/**
 * Test leads created by the old cosmiq-os-web automation:
 * - tests/test-live-form.mjs  -> "Alpha Dynamics Logistics" / "Anand Nair"
 * - Playwright enquiries specs -> "Test Business Co" / "Agency" (@example.com)
 */
const CANDIDATE_SQL = `
  SELECT si.id, si.channel, si.company_name, si.contact_person, si.email,
         si.external_user_id, si.created_at
  FROM service_intakes si
  WHERE
    LOWER(si.company_name) IN ('test business co', 'alpha dynamics logistics')
    OR LOWER(si.contact_person) LIKE '%tester%'
    OR LOWER(si.contact_person) LIKE '%anand nair%'
    OR LOWER(si.email) LIKE '%@example.com'
    OR LOWER(si.email) LIKE '%@alphadynamics.com'
    OR LOWER(si.company_name) LIKE 'test %'
    OR EXISTS (
      SELECT 1 FROM messages m
      WHERE m.session_id = si.session_id
        AND (
          LOWER(m.content) LIKE '%live test inquiry submitted from browser automation%'
          OR LOWER(m.content) LIKE '%e2e tester%'
          OR LOWER(m.content) LIKE '%all tester%'
        )
    )
  ORDER BY si.id
`;

async function main() {
  const apply = process.argv.includes('--apply');
  const config = loadConfig();
  const db = await openDatabase(resolveDatabaseTarget(config), {
    migrationUrl: config.DATABASE_URL_UNPOOLED,
  });

  try {
    const { rows } = await db.query<CandidateRow>(CANDIDATE_SQL);
    console.log(`Database: ${db.target}`);
    console.log(`Candidate test leads: ${rows.length}`);

    if (rows.length === 0) {
      console.log('Nothing to purge.');
      return;
    }

    for (const row of rows) {
      console.log(
        `  #${row.id}  ${row.created_at}  [${row.channel}]  ` +
          `${row.company_name || '(no company)'} / ${row.contact_person || '(no contact)'} / ` +
          `${row.email || '(no email)'}  (${row.external_user_id})`,
      );
    }

    if (!apply) {
      console.log('\nDry run only. Re-run with --apply to delete these rows:');
      console.log('  npm run leads:purge -- --apply');
      return;
    }

    for (const row of rows) {
      await db.query('DELETE FROM admin_notifications WHERE intake_id = $1', [row.id]);
      const deleted = await deleteIntake(db, row.id);
      if (!deleted) continue;
      await createLog(db, {
        channel: deleted.channel,
        external_user_id: deleted.external_user_id,
        session_id: deleted.session_id,
        direction: 'system',
        event: 'intake.deleted',
        message: `Lead #${deleted.id} (${deleted.company_name || deleted.external_user_id}) deleted by purge-test-leads.`,
        payload: { intakeId: deleted.id, reason: 'automated test lead cleanup' },
      });
      console.log(`Deleted lead #${row.id}.`);
    }
    console.log(`\nDeleted ${rows.length} test lead(s).`);
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error('[leads:purge] Failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
