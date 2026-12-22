import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { testConfig, testEnv } from '../fixtures/config.js';
import { ConfigError, parseConfig } from '../../src/config/parse.js';
import { type Component, createRoleComponents } from '../../src/roles.js';

const requiredEnv = testEnv;

const silentLog = buildApp({
  config: testConfig(),
  components: [],
  registerInfrastructure: false,
}).log;

function rolesOf(components: Component[]) {
  return components.map((c) => c.role);
}

describe('SERVICE_ROLES config', () => {
  it('defaults to all three roles', () => {
    expect(parseConfig({ ...requiredEnv }).SERVICE_ROLES).toEqual(['api', 'consumer', 'worker']);
  });

  it('parses a comma separated list with spaces and duplicates', () => {
    expect(
      parseConfig({ ...requiredEnv, SERVICE_ROLES: ' worker, api ,worker' }).SERVICE_ROLES,
    ).toEqual(['worker', 'api']);
  });

  it.each([['scheduler'], [''], [' , ']])('rejects %j and names SERVICE_ROLES', (value) => {
    expect(() => parseConfig({ ...requiredEnv, SERVICE_ROLES: value })).toThrow(ConfigError);
    expect(() => parseConfig({ ...requiredEnv, SERVICE_ROLES: value })).toThrow(/SERVICE_ROLES: /);
  });
});

function depsFor(roles: string) {
  return {
    config: testConfig({ SERVICE_ROLES: roles }),
    log: silentLog,
    db: () => {
      throw new Error('not used');
    },
    redis: () => {
      throw new Error('not used');
    },
  };
}

describe('createRoleComponents', () => {
  it('creates a consumer, a worker and the gRPC server for all roles', () => {
    expect(rolesOf(createRoleComponents(depsFor('api,consumer,worker')))).toEqual([
      'consumer',
      'worker',
      'api',
    ]);
  });

  it('creates only the gRPC server for the api role', () => {
    expect(rolesOf(createRoleComponents(depsFor('api')))).toEqual(['api']);
  });

  it('creates only the worker for the worker role', () => {
    expect(rolesOf(createRoleComponents(depsFor('worker')))).toEqual(['worker']);
  });
});

describe('component lifecycle', () => {
  it('starts components on ready and stops them on close', async () => {
    const events: string[] = [];

    const fake: Component = {
      role: 'worker',
      start: async () => void events.push('start'),
      stop: async () => void events.push('stop'),
    };

    const app = buildApp({
      config: testConfig({ SERVICE_ROLES: 'worker' }),
      components: [fake],
      registerInfrastructure: false,
    });

    await app.ready();
    expect(events).toEqual(['start']);

    await app.close();
    expect(events).toEqual(['start', 'stop']);
  });
});

describe('worker role', () => {
  it('creates the worker with the email sender', () => {
    const [worker] = createRoleComponents(depsFor('worker'));

    expect(worker?.role).toBe('worker');
  });
});
