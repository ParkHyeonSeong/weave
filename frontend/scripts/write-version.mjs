import { readFileSync, writeFileSync } from 'node:fs';

const buildId = readFileSync('.next/BUILD_ID', 'utf8').trim();
const { scrumSchemaVersion } = JSON.parse(readFileSync('library/scrumSchema.json', 'utf8'));
if (!buildId || !Number.isSafeInteger(scrumSchemaVersion) || scrumSchemaVersion < 1) {
  throw new Error('Invalid build ID or Scrum schema version');
}

writeFileSync('public/version.json', JSON.stringify({ buildId, scrumSchemaVersion }));
