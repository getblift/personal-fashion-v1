import type { ImageGenerator } from '@stylist/model-gateway';
import { describe, expect, it } from 'vitest';
import { MemoryBlobStore } from '../src/blob.js';
import { buildServer } from '../src/server.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50, 7)]);
const ITEM = JPEG.toString('base64');
const DEV = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function setup() {
  const blobs = new MemoryBlobStore();
  let renders = 0;
  const generator: ImageGenerator = {
    provider: 'fake',
    async generate(req) { renders++; return { image: Buffer.from([0xff, 0xd8, 9]), model: req.model, latencyMs: 1, estimatedCostUsd: 0.06, responseKeys: [] }; },
  };
  const app = buildServer({ pool: null, version: 't', logger: false, modelTryOn: { blobs, generator, maxGarments: 3, check: false } });
  return { app, blobs, renders: () => renders };
}

describe('model try-on before sign-in', () => {
  it('uses only our stored model photo, one per device, and caches the look', async () => {
    const { app, blobs, renders } = setup();
    const send = (device: string, garments = [ITEM]) => app.inject({ method: 'POST', url: '/v1/model-try-on', headers: { 'x-device-id': device }, payload: { model: 'men', garments } });
    expect((await send(DEV)).statusCode).toBe(503); // no model photo yet
    await blobs.put('products/models/men.jpg', JPEG);
    const first = await send(DEV);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ cached: false });
    // The same look again, from another device: served from the cache, no new render.
    const again = await send('aaaaaaaa-bbbb-4ccc-8ddd-000000000000');
    expect(again.json()).toMatchObject({ cached: true });
    expect(renders()).toBe(1);
    // A new look from the first device: its free try-on is used up.
    const other = Buffer.concat([JPEG, Buffer.from([1])]).toString('base64');
    const second = await send(DEV, [other]);
    expect(second.statusCode).toBe(429);
    expect(second.json()).toMatchObject({ code: 'sign_in' });
  });
  it('made-up device IDs from one address stop after 3 new renders a day', async () => {
    const { app, blobs } = setup();
    await blobs.put('products/models/men.jpg', JPEG);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      const dev = `aaaaaaaa-bbbb-4ccc-8ddd-00000000000${i}`;
      const look = Buffer.concat([JPEG, Buffer.from([i])]).toString('base64');
      codes.push((await app.inject({ method: 'POST', url: '/v1/model-try-on', headers: { 'x-device-id': dev }, payload: { model: 'men', garments: [look] } })).statusCode);
    }
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });
  it('needs a device ID and a model choice', async () => {
    const { app } = setup();
    expect((await app.inject({ method: 'POST', url: '/v1/model-try-on', payload: { model: 'men', garments: [ITEM] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/v1/model-try-on', headers: { 'x-device-id': DEV }, payload: { model: 'me', garments: [ITEM] } })).statusCode).toBe(400);
  });
});
