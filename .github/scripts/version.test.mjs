import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifierVersion, versionCode } from './version.mjs';

test('première version, sans rien de publié', () => {
  assert.deepEqual(verifierVersion('v0.1.0', []), { version: '0.1.0', code: 1000, precedente: '' });
});

test('le versionCode augmente toujours avec la version', () => {
  const ordre = ['v0.0.1', 'v0.0.999', 'v0.1.0', 'v0.9.0', 'v0.10.0', 'v0.999.999', 'v1.0.0', 'v2.0.0', 'v2100.0.0'];
  const codes = ordre.map(versionCode);
  assert.deepEqual(codes, [...new Set(codes)].sort((a, b) => a - b));
});

test('compare avec la plus grande version publiée, dans le désordre', () => {
  const publies = ['v0.9.0', 'v0.10.0', 'v0.2.0', 'autre-chose'];
  assert.equal(verifierVersion('v0.11.0', publies).precedente, 'v0.10.0');
  assert.throws(() => verifierVersion('v0.9.1', publies), /n'a pas augmenté.*v0\.10\.0/);
});

test('refuse un numéro déjà publié', () => {
  assert.throws(() => verifierVersion('v0.1.0', ['v0.1.0']), /n'a pas augmenté/);
});

test('refuse les tags mal formés', () => {
  for (const tag of ['v1', 'v1.0', '1.0.0', 'v1.0.0-beta', 'v01.0.0', 'vtest', 'v1.0.0\n', '', undefined]) {
    assert.throws(() => versionCode(tag), /n'est pas un numéro de version/, String(tag));
  }
});

test('refuse v0.0.0 et les numéros trop grands', () => {
  assert.throws(() => versionCode('v0.0.0'), /réservé/);
  for (const tag of ['v0.1000.0', 'v0.0.1000', 'v2100.0.1']) {
    assert.throws(() => versionCode(tag), /trop grand/);
  }
});
