// Tests generated using AI

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(appDir, 'BrowserRouteSwitch.jsx'), 'utf8');

describe('BrowserRouteSwitch eager landing routes', () => {
  test.each(['Home', 'ArtistArray', 'ArtistDetail'])(
    '%s is imported eagerly and not wrapped in lazyWithPreload',
    (pageName) => {
      expect(source).toMatch(new RegExp(`import\\s+${pageName}\\s+from\\s+['"]js/pages/${pageName}['"];`));
      expect(source).not.toMatch(new RegExp(`\\b${pageName}:\\s*lazyWithPreload\\(`));
      expect(source).toMatch(new RegExp(`\\b${pageName},`));
    }
  );

  test('secondary routes stay lazy-loaded via lazyWithPreload', () => {
    expect(source).toMatch(/Settings:\s*lazyWithPreload\(/);
    expect(source).toMatch(/AlbumDetail:\s*lazyWithPreload\(/);
  });
});
