import assert from 'node:assert/strict';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {tempDir} from '@appium/support';
import * as YAML from 'yaml';

import {loadExtensions} from '../../../lib/extension/index.js';
import {Manifest} from '../../../lib/extension/manifest/index.js';
import {resetSchema} from '../../../lib/schema/schema.js';

describe('hoisted project extensions', function () {
  let root: string;
  let home: string;
  let manifest: Manifest;

  const driver = {driverName: 'probe', automationName: 'Probe', platformNames: ['Fake'], mainClass: 'Probe'};
  const plugin = {pluginName: 'example', mainClass: 'Example'};

  async function writePackage(dir: string, pkg: object) {
    await mkdir(dir, {recursive: true});
    await writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg));
  }

  async function install(name: string, appium: object, base = root, version = '1.0.0') {
    const dir = path.join(base, 'node_modules', name);
    await writePackage(dir, {name, version, appium, peerDependencies: {appium: '^4.0.0'}});
    return dir;
  }

  beforeEach(async function () {
    root = await tempDir.openDir();
    home = path.join(root, 'packages', 'app');
    manifest = Manifest.getInstance(home);
    await writePackage(home, {
      name: 'app',
      dependencies: {appium: '^4.0.0', '@scope/driver': '*'},
      devDependencies: {'test-plugin': '*'},
      optionalDependencies: {'absent-plugin': '*', 'optional-plugin': '*'},
    });
  });

  afterEach(async function () {
    resetSchema();
    await rm(root, {recursive: true, force: true});
  });

  it('loads only declared drivers and plugins, including a driver with private package.json and an exported schema', async function () {
    const dir = path.join(root, 'node_modules', '@scope/driver');
    await writePackage(dir, {
      name: '@scope/driver',
      version: '1.0.0',
      type: 'module',
      exports: {'.': {import: './entry.js'}, './schema.json': './options.json'},
      peerDependencies: {appium: '^4.0.0'},
      appium: {...driver, schema: 'schema.json'},
    });
    await writeFile(path.join(dir, 'entry.js'), 'export class Probe {}');
    await writeFile(
      path.join(dir, 'options.json'),
      JSON.stringify({type: 'object', properties: {enabled: {type: 'boolean'}}}),
    );
    await install('test-plugin', plugin);
    await install('optional-plugin', {...plugin, pluginName: 'optional'});
    await install('sibling-only', {...plugin, pluginName: 'sibling'});
    const {driverConfig, pluginConfig} = await loadExtensions(home);
    assert.deepEqual(Object.keys(driverConfig.installedExtensions), ['probe']);
    assert.equal((await driverConfig.requireAsync('probe')).name, 'Probe');
    assert.deepEqual(Object.keys(pluginConfig.installedExtensions).sort(), ['example', 'optional']);
  });

  it('keeps a local install ahead of a hoisted package with the same extension name', async function () {
    await install('@scope/driver', driver);
    const local = await install('other-driver', driver, home, '2.0.0');
    const {drivers} = await manifest.read();
    assert.equal(drivers.probe.installPath, local);
  });

  it('keeps the first declaration when two hoisted packages provide the same plugin', async function () {
    await install('test-plugin', plugin);
    await install('optional-plugin', plugin);
    assert.equal((await manifest.read()).plugins.example.pkgName, 'test-plugin');
  });

  it('does not infer project dependencies from a parent that depends on Appium', async function () {
    await writePackage(root, {dependencies: {appium: '^4.0.0'}});
    await writePackage(home, {dependencies: {'test-plugin': '*'}});
    await install('test-plugin', plugin);
    assert.deepEqual((await manifest.read()).plugins, {});
  });

  it('refreshes hoisted packages without persisting them or dropping local writes', async function () {
    const dir = await install('@scope/driver', driver);
    await manifest.read();
    assert.ok(manifest.hasDriver('probe'));
    const local = await install('local-plugin', plugin, home);
    const pkg = JSON.parse(await readFile(path.join(local, 'package.json'), 'utf8'));
    manifest.addExtensionFromPackage(pkg, path.join(local, 'package.json'));
    await manifest.write();
    const cache = YAML.parse(await readFile(manifest.manifestPath!, 'utf8'));
    assert.deepEqual(cache.drivers, {});
    assert.equal(cache.plugins.example.installPath, local);
    await install('@scope/driver', driver, root, '2.0.0');
    assert.equal((await manifest.read()).drivers.probe.version, '2.0.0');
    await rm(dir, {recursive: true});
    assert.deepEqual((await manifest.read()).drivers, {});
  });
});
