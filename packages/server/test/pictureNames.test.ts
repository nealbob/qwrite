import { describe, expect, it } from 'vitest';
import { referencedImages } from '../src/assets.js';

describe('picture file names', () => {
  it('are read whole, with spaces, brackets, %20 or a title', () => {
    const md = '![](assets/a b.png) ![x](<c d.png>) ![y [@k]](plot (2).png "A title"){width="50%"} ![](e%20f.png) ![](g.png )';
    expect(referencedImages(md)).toEqual(['assets/a b.png', 'c d.png', 'plot (2).png', 'e f.png', 'g.png']);
  });
});
