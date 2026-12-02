import { randomBytes } from 'node:crypto';
import { expect } from 'chai';
import sinon from 'sinon';
import { create, WriteEntry } from 'tar';
import { fetchAndDiscoverSkillBundles, fetchAndExtractSkillBundle, parseGithubUrl } from './github-skill-bundle';

/**
 * Real tar round trips through the tar 8 reader (narella.28 port off tar 7's stream Parser).
 * Archives are built with tar 8's own `create()`, served as the body of a real `Response`
 * from a stubbed `fetch`, and parsed by the production code path — nothing in tar is mocked.
 * The layout mirrors GitHub's tarball endpoint: one top-level `{owner}-{repo}-{sha}/` dir.
 */

const TOP = 'anthropics-skills-0123abc';

const SKILL_MD = (name: string) => `---\nname: ${name}\ndescription: test skill\n---\n\n# ${name}\n`;

type FileSpec = { path: string; body: string | Uint8Array; type?: 'Directory' | 'SymbolicLink'; linkpath?: string };

function writeEntries(files: FileSpec[]): WriteEntry[] {
  return files.map((f) =>
    f.type === 'Directory'
      ? new WriteEntry({ path: f.path, type: 'Directory', mode: 0o755 })
      : f.type === 'SymbolicLink'
        ? new WriteEntry({ path: f.path, type: 'SymbolicLink', linkpath: f.linkpath })
        : new WriteEntry({ path: f.path, mode: 0o644 }, f.body)
  );
}

/** A gzipped archive as a web stream — what `fetch` hands the parser in production. */
function gzipStream(files: FileSpec[]): ReadableStream<Uint8Array> {
  return create({ gzip: true, preservePaths: true }, writeEntries(files)) as unknown as ReadableStream<Uint8Array>;
}

async function plainTarBytes(files: FileSpec[]): Promise<Uint8Array> {
  const stream = create({ preservePaths: true }, writeEntries(files)) as unknown as ReadableStream<Uint8Array>;

  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function stubGithub(body: BodyInit): sinon.SinonStub {
  return sinon.stub(globalThis, 'fetch').callsFake(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/tarball/')) return new Response(body, { status: 200 });

    return new Response(JSON.stringify({ private: false, visibility: 'public' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected the promise to reject');
}

const byPath = (files: { path: string; content: Buffer }[]) =>
  Object.fromEntries(files.map((f) => [f.path, f.content.toString('utf8')]));

describe('github-skill-bundle (tar 8 round trip)', () => {
  let savedToken: string | undefined;

  beforeEach(() => {
    savedToken = process.env.GITHUB_API_TOKEN;
    process.env.GITHUB_API_TOKEN = 'test-token'; // silences the missing-token warning
  });

  afterEach(() => {
    sinon.restore();
    if (savedToken === undefined) delete process.env.GITHUB_API_TOKEN;
    else process.env.GITHUB_API_TOKEN = savedToken;
  });

  describe('fetchAndExtractSkillBundle', () => {
    it('extracts the files under the sub-path, byte for byte, and skips non-files and vendored dirs', async () => {
      const binary = randomBytes(4096);
      stubGithub(
        gzipStream([
          { path: `${TOP}/`, body: '', type: 'Directory' },
          { path: `${TOP}/README.md`, body: 'repo readme' },
          { path: `${TOP}/skills/`, body: '', type: 'Directory' },
          { path: `${TOP}/skills/pdf/`, body: '', type: 'Directory' },
          { path: `${TOP}/skills/pdf/SKILL.md`, body: SKILL_MD('pdf') },
          { path: `${TOP}/skills/pdf/lib/helper.py`, body: 'print("hi")\n' },
          { path: `${TOP}/skills/pdf/lib/blob.bin`, body: binary },
          { path: `${TOP}/skills/pdf/node_modules/x/index.js`, body: 'vendored' },
          { path: `${TOP}/skills/pdf/link.md`, body: '', type: 'SymbolicLink', linkpath: '../../README.md' },
          { path: `${TOP}/skills/docx/SKILL.md`, body: SKILL_MD('docx') },
        ])
      );

      const files = await fetchAndExtractSkillBundle(
        parseGithubUrl('https://github.com/anthropics/skills/tree/main/skills/pdf')
      );

      expect(files.map((f) => f.path).sort()).to.deep.equal(['SKILL.md', 'lib/blob.bin', 'lib/helper.py']);
      expect(byPath(files)['SKILL.md']).to.equal(SKILL_MD('pdf'));
      expect(byPath(files)['lib/helper.py']).to.equal('print("hi")\n');
      const blob = files.find((f) => f.path === 'lib/blob.bin');
      expect(Buffer.isBuffer(blob?.content), 'content must be a Buffer').to.equal(true);
      expect(blob?.content.equals(binary), 'binary content must round-trip exactly').to.equal(true);
    });

    it('skips a file over the 1 MB per-file cap without failing the bundle', async () => {
      stubGithub(
        gzipStream([
          { path: `${TOP}/SKILL.md`, body: SKILL_MD('root') },
          { path: `${TOP}/huge.bin`, body: randomBytes(1024 * 1024 + 1) },
        ])
      );

      const files = await fetchAndExtractSkillBundle(parseGithubUrl('https://github.com/foo/my-skill'));

      expect(files.map((f) => f.path)).to.deep.equal(['SKILL.md']);
    });

    it('requires SKILL.md at the bundle root', async () => {
      stubGithub(gzipStream([{ path: `${TOP}/skills/pdf/notes.md`, body: 'no skill' }]));

      const err = await rejection(
        fetchAndExtractSkillBundle(parseGithubUrl('https://github.com/anthropics/skills/tree/main/skills/pdf'))
      );

      expect(err.message).to.contain('must contain a SKILL.md');
    });

    it('rejects an entry path that climbs out with ..', async () => {
      stubGithub(
        gzipStream([
          { path: `${TOP}/SKILL.md`, body: SKILL_MD('root') },
          { path: `${TOP}/../../evil.txt`, body: 'escape' },
        ])
      );

      const err = await rejection(fetchAndExtractSkillBundle(parseGithubUrl('https://github.com/foo/my-skill')));

      expect(err.message).to.contain('unsafe path');
    });

    it('rejects an archive with more than one top-level directory', async () => {
      stubGithub(
        gzipStream([
          { path: `${TOP}/SKILL.md`, body: SKILL_MD('root') },
          { path: 'other-top/SKILL.md', body: SKILL_MD('other') },
        ])
      );

      const err = await rejection(fetchAndExtractSkillBundle(parseGithubUrl('https://github.com/foo/my-skill')));

      expect(err.message).to.contain('single top-level directory');
    });

    it('rejects a truncated archive instead of returning a short file', async () => {
      // tar 8 reports a cut-off body only as a TAR_BAD_ARCHIVE *warning*; the body just ends.
      const full = await plainTarBytes([
        { path: `${TOP}/SKILL.md`, body: SKILL_MD('root') },
        { path: `${TOP}/data.txt`, body: 'z'.repeat(4000) },
      ]);
      stubGithub(full.slice(0, full.length - 1024 - 2000)); // drop the end blocks and half the body

      const err = await rejection(fetchAndExtractSkillBundle(parseGithubUrl('https://github.com/foo/my-skill')));

      expect(err.message).to.contain('truncated');
    });

    it('enforces the 5 MB per-request byte budget', async () => {
      const files: FileSpec[] = [{ path: `${TOP}/SKILL.md`, body: SKILL_MD('root') }];
      for (let i = 0; i < 6; i++) files.push({ path: `${TOP}/part${i}.bin`, body: randomBytes(1024 * 1024 - 1) });
      stubGithub(gzipStream(files));

      const err = await rejection(fetchAndExtractSkillBundle(parseGithubUrl('https://github.com/foo/my-skill')));

      expect(err.message).to.contain('maximum size');
    });

    it('enforces the 500-file limit', async () => {
      const files: FileSpec[] = [{ path: `${TOP}/SKILL.md`, body: SKILL_MD('root') }];
      for (let i = 0; i < 500; i++) files.push({ path: `${TOP}/f${i}.txt`, body: `${i}` });
      stubGithub(gzipStream(files));

      const err = await rejection(fetchAndExtractSkillBundle(parseGithubUrl('https://github.com/foo/my-skill')));

      expect(err.message).to.contain('maximum of 500 files');
    });
  });

  describe('fetchAndDiscoverSkillBundles', () => {
    it('finds the named bundle, assigns nested files to the deepest bundle, and reads the frontmatter name', async () => {
      stubGithub(
        gzipStream([
          { path: `${TOP}/README.md`, body: 'repo readme' },
          { path: `${TOP}/document-skills/pdf/SKILL.md`, body: SKILL_MD('pdf-skill') },
          { path: `${TOP}/document-skills/pdf/scripts/fill.py`, body: 'fill()' },
          { path: `${TOP}/document-skills/pdf/nested/SKILL.md`, body: SKILL_MD('nested') },
          { path: `${TOP}/document-skills/pdf/nested/x.py`, body: 'x' },
          { path: `${TOP}/document-skills/docx/SKILL.md`, body: SKILL_MD('docx') },
          { path: `${TOP}/document-skills/docx/big.txt`, body: 'not requested' },
        ])
      );

      const bundles = await fetchAndDiscoverSkillBundles(
        { owner: 'anthropics', repo: 'skills', ref: 'HEAD', subPath: '' },
        ['pdf', 'pdf']
      );

      expect(bundles).to.have.length(1);
      expect(bundles[0].path).to.equal('document-skills/pdf');
      expect(bundles[0].name).to.equal('pdf-skill');
      expect(byPath(bundles[0].files)).to.deep.equal({ 'SKILL.md': SKILL_MD('pdf-skill'), 'scripts/fill.py': 'fill()' });
    });

    it('lists the available skills when the requested one is missing', async () => {
      stubGithub(
        gzipStream([
          { path: `${TOP}/a/SKILL.md`, body: SKILL_MD('a') },
          { path: `${TOP}/b/SKILL.md`, body: SKILL_MD('b') },
        ])
      );

      const err = await rejection(
        fetchAndDiscoverSkillBundles({ owner: 'o', repo: 'r', ref: 'HEAD', subPath: '' }, ['missing'])
      );

      expect(err.message).to.contain('Available skills: a, b.');
    });
  });
});
