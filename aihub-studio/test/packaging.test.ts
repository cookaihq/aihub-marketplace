import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const TEST_PARENT = fileURLToPath(new URL('..', import.meta.url));
const PACKAGE_ROOT = basename(TEST_PARENT) === '.test-build' ? dirname(TEST_PARENT) : TEST_PARENT;
const MARKETPLACE_ROOT = resolve(PACKAGE_ROOT, '..');

test('published Plugin runs outside the checkout without node_modules or original MCP', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aihub-package-'));
  const plugin = join(temp, 'relocated-aihub-studio');
  try {
    for (const part of ['package.json', 'scripts', 'dist', 'catalog', 'skills', 'references', '.codex-plugin', '.claude-plugin', '.codebuddy-plugin', 'LICENSE']) {
      await cp(join(PACKAGE_ROOT, part), join(plugin, part), { recursive: true });
    }
    for (const [model, skill, media] of [
      ['gpt-image-2.6-flare', 'aihub-image', 'image'],
      ['gpt-image-2.6-sunburst', 'aihub-image', 'image'],
      ['seedance-2.5', 'aihub-video', 'video'],
      ['eleven_v4/text-to-speech', 'aihub-audio', 'audio'],
      ['suno/music', 'aihub-music', 'audio'],
    ] as const) {
      const { stdout } = await exec(process.execPath, [join(plugin, 'scripts/aihub.mjs'), 'describe', '--skill', skill, '--model', model], { cwd: temp, timeout: 10_000 });
      const output = JSON.parse(stdout);
      assert.equal(output.status, 'ok');
      assert.equal(output.media, media);
      assert.equal(output.model, model);
      assert.equal(output.protocol, 'v3-async-task');
      assert.equal(output.endpoint, 'POST /v3/task/submit');
    }
    const fixtureHome = join(temp, 'user');
    const config = join(fixtureHome, '.config', 'aihub-studio');
    const legacy = join(fixtureHome, '.config', 'aihub');
    const ordinary = join(fixtureHome, '.config', 'aihub-image', '.env');
    await mkdir(join(config, 'aihub-image'), { recursive: true });
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, '.env'), 'AIHUB_API_KEY=fixture-legacy-key');
    await mkdir(join(fixtureHome, '.config', 'aihub-image'), { recursive: true });
    await writeFile(join(config, '.env'), 'AIHUB_API_KEY=fixture-shared-key\nAIHUB_BASE_URL=https://fixture.invalid');
    await writeFile(join(config, '.env.aihub-image'), 'AIHUB_API_KEY=fixture-image-key');
    await writeFile(ordinary, 'AIHUB_API_KEY=fixture-ordinary-key\nAIHUB_BASE_URL=https://ordinary.invalid');
    // Only the child process uses this isolated user directory; never read the tester's credentials.
    const env = { ...process.env, HOME: fixtureHome, USERPROFILE: fixtureHome, AIHUB_API_KEY: '', AIHUB_BASE_URL: '' };
    const fixtureKeys = ['fixture-shared-key', 'fixture-image-key', 'fixture-directory-key', 'fixture-ordinary-key', 'fixture-project-key', 'fixture-legacy-key'];
    const checkNoKeys = (output: string) => {
      for (const key of fixtureKeys) assert.ok(!output.includes(key), 'CLI output must not expose fixture credentials');
    };
    const command = async (...args: string[]) => {
      try {
        const { stdout, stderr } = await exec(process.execPath, [join(plugin, 'scripts/aihub.mjs'), ...args], { cwd: temp, env, timeout: 10_000 });
        checkNoKeys(stdout + stderr);
        return JSON.parse(stdout);
      } catch (error) {
        const output = error as { stdout?: string; stderr?: string };
        checkNoKeys((output.stdout ?? '') + (output.stderr ?? ''));
        throw error;
      }
    };
    const doctor = (skill: string, ...flags: string[]) => command('doctor', '--skill', skill, ...flags);
    const manifest = JSON.parse(await readFile(join(plugin, '.claude-plugin/plugin.json'), 'utf8'));
    const inspection = await command('config-check', '--skill', 'aihub-image');
    assert.deepEqual(inspection.consumer, { kind: 'plugin', name: manifest.name });
    assert.equal(inspection.fields.AIHUB_API_KEY.source, join(config, '.env'));
    assert.ok(!inspection.layers.some((layer: { path: string }) => layer.path === join(config, '.env.aihub-image')));
    assert.ok(inspection.layers.every((layer: { path: string }) => !layer.path.startsWith(`${legacy}${sep}`)));
    assert.equal((await doctor('aihub-video')).config_sources.AIHUB_API_KEY, join(config, '.env'));
    assert.equal((await doctor('aihub-image')).config_sources.AIHUB_API_KEY, join(config, '.env'));
    assert.equal((await doctor('aihub-image', '--use-global-config')).config_sources.AIHUB_API_KEY, join(config, '.env'));
    await writeFile(join(config, 'aihub-image', '.env'), 'AIHUB_API_KEY=fixture-directory-key');
    assert.equal((await doctor('aihub-image')).config_sources.AIHUB_API_KEY, join(config, 'aihub-image', '.env'));
    await assert.rejects(doctor('aihub-image', '--no-global-config'), (error: unknown) => {
      const output = JSON.parse((error as { stdout: string }).stdout);
      assert.equal(output.status, 'not_submitted');
      assert.match(output.error, /disabled by --no-global-config/);
      return true;
    });
    await assert.rejects(doctor('aihub-image', '--no-global-config', '--use-global-config'), (error: unknown) => {
      assert.match(JSON.parse((error as { stdout: string }).stdout).error, /Do not combine/);
      return true;
    });

    await rm(join(config, '.env.aihub-image'));
    await rm(join(config, 'aihub-image', '.env'));
    await writeFile(join(config, '.env'), 'AIHUB_API_KEY=""\nAIHUB_BASE_URL=https://fixture.invalid');
    const partial = await doctor('aihub-image');
    assert.equal(partial.service_url, 'https://api.aihubmax.com');
    assert.deepEqual(partial.config_sources, { AIHUB_API_KEY: ordinary });
    assert.deepEqual((await doctor('aihub-image', '--use-global-config')).config_sources, partial.config_sources);

    await rm(config, { recursive: true });
    const fallback = await doctor('aihub-image');
    assert.equal(fallback.status, 'ok');
    assert.equal(fallback.service_url, 'https://api.aihubmax.com');
    assert.deepEqual(fallback.config_sources, { AIHUB_API_KEY: ordinary });
    await assert.rejects(doctor('aihub-image', '--no-global-config'), (error: unknown) => {
      assert.match(JSON.parse((error as { stdout: string }).stdout).error, /disabled by --no-global-config/);
      return true;
    });

    // The packaged CLI must skip unreadable files in both global directory forms.
    await rm(ordinary);
    await assert.rejects(doctor('aihub-image'), (error: unknown) => {
      assert.match(JSON.parse((error as { stdout: string }).stdout).error, /Missing AIHUB_API_KEY/);
      return true;
    });
    await mkdir(ordinary);
    const unreadablePlugin = join(config, '.env');
    await mkdir(unreadablePlugin, { recursive: true });
    const project = join(temp, '.env.local');
    await writeFile(project, 'AIHUB_API_KEY=fixture-project-key\nAIHUB_BASE_URL=https://project.invalid');
    for (const path of [unreadablePlugin, ordinary]) {
      await assert.rejects(doctor('aihub-image'), (error: unknown) => {
        assert.equal(JSON.parse((error as { stdout: string }).stdout).error, `Cannot read configuration file: ${path}`);
        return true;
      });
      const disabled = await doctor('aihub-image', '--no-global-config');
      assert.equal(disabled.service_url, 'https://api.aihubmax.com');
      assert.deepEqual(disabled.config_sources, { AIHUB_API_KEY: project });
      await rm(path, { recursive: true });
    }
    await assert.rejects(command('doctor'), (error: unknown) => {
      assert.equal(JSON.parse((error as { stdout: string }).stdout).error, 'Missing --skill');
      return true;
    });
    await assert.rejects(doctor('unknown-skill'), (error: unknown) => {
      assert.match(JSON.parse((error as { stdout: string }).stdout).error, /--skill must be one of/);
      return true;
    });
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('Plugin sources agree and each Skill has its own version and matching prefix', async () => {
  const pkg = JSON.parse(await readFile(join(PACKAGE_ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(join(PACKAGE_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, pkg.version); assert.equal(lock.packages[''].version, pkg.version);
  for (const manifest of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.codebuddy-plugin/plugin.json']) {
    const data = JSON.parse(await readFile(join(PACKAGE_ROOT, manifest), 'utf8'));
    assert.equal(data.name, pkg.name); assert.equal(data.version, pkg.version);
  }
  for (const marketManifest of ['.claude-plugin/marketplace.json', '.codebuddy-plugin/marketplace.json', '.agents/plugins/marketplace.json']) {
    const marketPath = join(MARKETPLACE_ROOT, marketManifest);
    const marketplace = JSON.parse(await readFile(marketPath, 'utf8'));
    const entry = marketplace.plugins.find((item: { name: string }) => item.name === pkg.name);
    assert.ok(entry, `${marketManifest} must declare ${pkg.name}`);
    if (entry.version !== undefined) assert.equal(entry.version, pkg.version, `${marketManifest} version must match package.json`);
  }
  const requirements = JSON.parse(await readFile(join(PACKAGE_ROOT, 'references/credentials.json'), 'utf8'));
  assert.equal(requirements.consumer.kind, 'plugin');
  assert.equal(requirements.consumer.name, pkg.name);
  const skillNames = (await readdir(join(PACKAGE_ROOT, 'skills'), { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  assert.deepEqual([...requirements.consumer.skills].sort(), skillNames);
  assert.deepEqual(Object.keys(requirements.keys), ['AIHUB_API_KEY']);
  assert.equal(requirements.keys.AIHUB_API_KEY.required, true);
  assert.equal(requirements.keys.AIHUB_API_KEY.sensitive, true);
  assert.deepEqual(requirements.groups ?? [], []);
  for (const name of skillNames) {
    const text = await readFile(join(PACKAGE_ROOT, 'skills', name, 'SKILL.md'), 'utf8');
    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    assert.ok(fmMatch, `${name}/SKILL.md must begin with YAML frontmatter`);
    const frontmatter = fmMatch[1]!;
    assert.equal(/^name:\s*(.+?)\s*$/m.exec(frontmatter)?.[1], name);
    const skillVersion = /^metadata:\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+version:\s*"([^"]+)"\r?$/m.exec(frontmatter)?.[1];
    assert.match(skillVersion ?? '', /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
    assert.match(frontmatter, new RegExp(`^description:\\s*v${skillVersion!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}｜`, 'm'));
  }
});
