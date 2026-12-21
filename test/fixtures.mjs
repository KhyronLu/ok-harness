import { statSync, realpathSync } from 'node:fs'

// Fixture IDs stay short for assertions. Match production's root checks.
export function registerFixtures(s, projects) {
  for (const linked of projects) {
    const path = realpathSync(linked.path)
    const { dev, ino } = statSync(path, { bigint: true })
    s.set('registered:' + linked.id, { linked, identity: [path, String(dev), String(ino)] })
  }
}
