import { createHmac } from 'node:crypto';
import {
  ConnectedAccount,
  createDataSource,
  type DataSource,
  PublishIntent,
  SocialPost,
  StaffMember,
  withTenant,
} from '@ai-staff/db';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signedInUser, startApp, type TestApp } from './helpers/app.js';

// The key Threads signs its callbacks with, set before the app reads its settings.
process.env.THREADS_APP_SECRET = 'threads-test-secret';
process.env.META_APP_SECRET = 'meta-test-secret';

let t: TestApp;
let db: DataSource;

beforeAll(async () => {
  t = await startApp();
  db = await createDataSource({
    host: process.env.DB_HOST!,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME!,
    username: process.env.DB_APP_USER!,
    password: process.env.DB_APP_PASSWORD!,
    poolSize: 2,
  }).initialize();
});

afterAll(async () => {
  await db.destroy();
  await t.close();
});

async function workspace(label: string) {
  const owner = await signedInUser(t, label);
  const ws = (
    await t
      .http()
      .post('/v1/workspaces')
      .set(owner.auth)
      .send({ name: `${label} Co` })
      .expect(201)
  ).body as { id: string };
  return { owner, workspaceId: ws.id, as: { ...owner.auth, 'X-Workspace-Id': ws.id } };
}

/** Runs the whole sign-in dance against the fixture network and returns the pending id the browser lands on. */
async function signIn(as: Record<string, string>, network = 'facebook') {
  const start = await t.http().post(`/v1/social/accounts/connect/${network}`).set(as).expect(200);
  const state = new URL(start.body.authUrl).searchParams.get('state')!;
  const callback = await t.http().get(`/v1/social/callback/${network}`).query({ code: 'abc', state }).expect(302);
  const landed = new URL(callback.headers.location!);
  return { state, landed };
}

describe('connecting a social account', () => {
  it('lists networks and says which are configured', async () => {
    const w = await workspace('net1');
    const res = await t.http().get('/v1/social/networks').set(w.as).expect(200);
    expect(res.body.map((n: { network: string }) => n.network)).toEqual([
      'facebook',
      'instagram',
      'linkedin',
      'threads',
      'tiktok',
      'x',
      'telegram',
      'discord',
    ]);
  });

  it('walks the sign-in, offers the accounts, saves the chosen one, and never returns a token', async () => {
    const w = await workspace('conn1');
    t.social.facebook.accounts = [
      { externalId: 'page-1', name: 'Northfield Studio', kind: 'page', accessToken: 'page-secret-token' },
      { externalId: 'page-2', name: 'Other Page', kind: 'page' },
    ];
    const { landed } = await signIn(w.as);
    expect(landed.pathname).toBe('/app/accounts');
    const pending = landed.searchParams.get('pending')!;

    const offered = await t.http().get(`/v1/social/pending/${pending}`).set(w.as).expect(200);
    expect(offered.body.accounts.map((a: { name: string }) => a.name)).toEqual(['Northfield Studio', 'Other Page']);
    expect(JSON.stringify(offered.body)).not.toMatch(
      /page-secret-token|fixture-token|accessToken|refreshToken|secretEnc/,
    );

    const saved = await t
      .http()
      .post(`/v1/social/pending/${pending}/select`)
      .set(w.as)
      .send({ externalIds: ['page-1'] })
      .expect(200);
    expect(saved.body).toHaveLength(1);
    expect(saved.body[0]).toMatchObject({ network: 'facebook', name: 'Northfield Studio', health: 'ok' });
    expect(JSON.stringify(saved.body)).not.toMatch(
      /page-secret-token|fixture-token|accessToken|refreshToken|secretEnc/,
    );

    const stored = await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
      m.findOneByOrFail(ConnectedAccount, { workspaceId: w.workspaceId }),
    );
    expect(stored.secretEnc).toMatch(/^v1\./);
    expect(stored.secretEnc).not.toContain('page-secret-token');
    // The choice is spent: choosing again does nothing.
    await t
      .http()
      .post(`/v1/social/pending/${pending}/select`)
      .set(w.as)
      .send({ externalIds: ['page-2'] })
      .expect(404);
  });

  it('a state works once, and a replayed callback does nothing', async () => {
    const w = await workspace('conn2');
    t.social.facebook.accounts = [{ externalId: 'p', name: 'P', kind: 'page' }];
    const { state } = await signIn(w.as);
    const again = await t.http().get('/v1/social/callback/facebook').query({ code: 'abc', state }).expect(302);
    expect(new URL(again.headers.location!).searchParams.get('error')).toMatch(/expired/i);
  });

  it('the state is tied to its network, and a denied sign-in connects nothing', async () => {
    const w = await workspace('conn3');
    const start = await t.http().post('/v1/social/accounts/connect/facebook').set(w.as).expect(200);
    const state = new URL(start.body.authUrl).searchParams.get('state')!;
    const wrong = await t.http().get('/v1/social/callback/instagram').query({ code: 'abc', state }).expect(302);
    expect(new URL(wrong.headers.location!).searchParams.get('error')).toMatch(/did not match/i);

    const second = await t.http().post('/v1/social/accounts/connect/facebook').set(w.as).expect(200);
    const state2 = new URL(second.body.authUrl).searchParams.get('state')!;
    const denied = await t
      .http()
      .get('/v1/social/callback/facebook')
      .query({ error: 'access_denied', state: state2 })
      .expect(302);
    expect(new URL(denied.headers.location!).searchParams.get('error')).toMatch(/did not allow/i);
    expect((await t.http().get('/v1/social/accounts').set(w.as).expect(200)).body).toEqual([]);
  });

  it("someone else cannot read or save another person's pending connection", async () => {
    const a = await workspace('conn4a');
    const b = await workspace('conn4b');
    t.social.facebook.accounts = [{ externalId: 'p', name: 'P', kind: 'page' }];
    const pending = (await signIn(a.as)).landed.searchParams.get('pending')!;
    await t.http().get(`/v1/social/pending/${pending}`).set(b.as).expect(404);
    await t
      .http()
      .post(`/v1/social/pending/${pending}/select`)
      .set(b.as)
      .send({ externalIds: ['p'] })
      .expect(404);
  });

  it('refuses an unknown network, and a callback with no state goes back with a readable error', async () => {
    const w = await workspace('conn5');
    await t.http().post('/v1/social/accounts/connect/myspace').set(w.as).expect(404);
    const res = await t.http().get('/v1/social/callback/facebook').expect(302);
    expect(new URL(res.headers.location!).searchParams.get('error')).toBeTruthy();
  });

  it('connecting again refreshes the same account and clears a broken state', async () => {
    const w = await workspace('conn6');
    t.social.facebook.accounts = [{ externalId: 'p', name: 'P', kind: 'page' }];
    const first = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${first}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
      m.update(ConnectedAccount, { id: account!.id }, { health: 'broken', healthReason: 'The token is invalid.' }),
    );
    const second = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [again] = (
      await t
        .http()
        .post(`/v1/social/pending/${second}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string; health: string }[];
    expect(again).toMatchObject({ id: account!.id, health: 'ok' });
    expect((await t.http().get('/v1/social/accounts').set(w.as).expect(200)).body).toHaveLength(1);
  });
});

describe('posts and disconnecting', () => {
  async function accountWithPost(label: string) {
    const w = await workspace(label);
    t.social.facebook.accounts = [{ externalId: 'p', name: 'Northfield', kind: 'page' }];
    const pending = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    const post = await withTenant(db, { workspaceId: w.workspaceId, userId: null }, async (m) => {
      const staff = await m.save(
        m.create(StaffMember, {
          workspaceId: w.workspaceId,
          roleKey: 'social_media',
          roleVersion: 1,
          displayName: 'Sam',
          signature: null,
          disclosure: 'ai_labelled',
          settings: {},
          state: 'active',
          pausedReason: null,
          dailyCapUsd: null,
        }),
      );
      const post = await m.save(
        m.create(SocialPost, {
          workspaceId: w.workspaceId,
          staffId: staff.id,
          accountId: account!.id,
          body: 'Hello',
          linkUrl: null,
          firstComment: null,
          media: [],
          state: 'scheduled',
          scheduledFor: new Date(Date.now() + 86_400_000),
          publishedAt: null,
          externalPostId: null,
          permalink: null,
        }),
      );
      await m.save(
        m.create(PublishIntent, {
          workspaceId: w.workspaceId,
          staffId: staff.id,
          accountId: account!.id,
          postId: post.id,
          idempotencyKey: `k-${uuidv7()}`,
          state: 'pending',
          notBefore: post.scheduledFor,
          claimedAt: null,
          attempts: 0,
          error: null,
          externalPostId: null,
        }),
      );
      return post;
    });
    return { ...w, account: account!, post };
  }

  it('lists posts for the calendar and cancels one that has not gone out', async () => {
    const w = await accountWithPost('post1');
    const list = await t.http().get('/v1/social/posts').set(w.as).expect(200);
    expect(list.body).toEqual([
      expect.objectContaining({
        id: w.post.id,
        state: 'scheduled',
        account: expect.objectContaining({ name: 'Northfield' }),
        publish: expect.objectContaining({ state: 'pending' }),
      }),
    ]);
    await t.http().post(`/v1/social/posts/${w.post.id}/cancel`).set(w.as).expect(200);
    await t.http().post(`/v1/social/posts/${w.post.id}/cancel`).set(w.as).expect(409);
  });

  it('shows a post the network is still processing, and says why it cannot be cancelled', async () => {
    const w = await accountWithPost('post1b');
    await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
      m.update(
        PublishIntent,
        { postId: w.post.id },
        { state: 'processing', ticket: 'container-1', processingSince: new Date(), checkAfter: new Date() },
      ),
    );
    const [row] = (await t.http().get('/v1/social/posts').set(w.as).expect(200)).body as {
      state: string;
      publish: { state: string };
    }[];
    expect(row).toMatchObject({ state: 'scheduled', publish: { state: 'processing' } });
    const refused = await t.http().post(`/v1/social/posts/${w.post.id}/cancel`).set(w.as).expect(409);
    expect(refused.body.title).toMatch(/already processing/);
  });

  it('only a failed or unclear post can be settled, and retrying queues it again', async () => {
    const w = await accountWithPost('post2');
    await t.http().post(`/v1/social/posts/${w.post.id}/resolve`).set(w.as).send({ outcome: 'retry' }).expect(409);
    await withTenant(db, { workspaceId: w.workspaceId, userId: null }, async (m) => {
      await m.update(SocialPost, { id: w.post.id }, { state: 'failed' });
      await m.update(PublishIntent, { postId: w.post.id }, { state: 'uncertain' });
    });
    await t.http().post(`/v1/social/posts/${w.post.id}/resolve`).set(w.as).send({ outcome: 'retry' }).expect(200);
    const intents = await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
      m.find(PublishIntent, { where: { postId: w.post.id } }),
    );
    expect(intents.map((i) => i.state).sort()).toEqual(['pending', 'uncertain']);
  });

  it('disconnecting stops what was waiting, wipes the tokens and keeps the history', async () => {
    const w = await accountWithPost('post3');
    await t.http().delete(`/v1/social/accounts/${w.account.id}`).set(w.as).expect(204);
    const row = await withTenant(db, { workspaceId: w.workspaceId, userId: null }, async (m) => ({
      account: await m.findOneByOrFail(ConnectedAccount, { id: w.account.id }),
      post: await m.findOneByOrFail(SocialPost, { id: w.post.id }),
      intent: await m.findOneByOrFail(PublishIntent, { postId: w.post.id }),
    }));
    expect(row.account.health).toBe('broken');
    expect(row.post.state).toBe('cancelled');
    expect(row.intent.state).toBe('cancelled');
  });

  it('deletes only a disconnected account, for good, and refuses one that is still connected', async () => {
    const w = await accountWithPost('post5');
    await t.http().delete(`/v1/social/accounts/${w.account.id}/remove`).set(w.as).expect(409);
    // Still connected, even if its login is about to run out: it must be disconnected first.
    await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
      m.update(ConnectedAccount, { id: w.account.id }, { health: 'degraded' }),
    );
    await t.http().delete(`/v1/social/accounts/${w.account.id}/remove`).set(w.as).expect(409);
    // Disconnecting leaves it broken; now it can go.
    await t.http().delete(`/v1/social/accounts/${w.account.id}`).set(w.as).expect(204);
    await t.http().delete(`/v1/social/accounts/${w.account.id}/remove`).set(w.as).expect(204);
    const left = await withTenant(db, { workspaceId: w.workspaceId, userId: null }, async (m) => ({
      account: await m.findOneBy(ConnectedAccount, { id: w.account.id }),
      post: await m.findOneBy(SocialPost, { id: w.post.id }),
    }));
    expect(left).toEqual({ account: null, post: null });
    expect((await t.http().get('/v1/social/accounts').set(w.as).expect(200)).body).toEqual([]);
    await t.http().delete(`/v1/social/accounts/${w.account.id}/remove`).set(w.as).expect(404);
  });

  it('takes a removed account out of a staff member\'s settings, and another workspace cannot remove it', async () => {
    const w = await accountWithPost('post6');
    const other = await workspace('post6b');
    await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
      m.update(
        StaffMember,
        { workspaceId: w.workspaceId },
        { settings: { accountIds: [w.account.id], signatures: { [w.account.id]: 'Sam' }, cadence: 3 } },
      ),
    );
    await t.http().delete(`/v1/social/accounts/${w.account.id}`).set(w.as).expect(204);
    await t.http().delete(`/v1/social/accounts/${w.account.id}/remove`).set(other.as).expect(404);
    await t.http().delete(`/v1/social/accounts/${w.account.id}/remove`).set(w.as).expect(204);
    const [staff] = await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) => m.find(StaffMember));
    expect(staff!.settings).toEqual({ accountIds: [], signatures: {}, cadence: 3 });
  });

  it('another workspace cannot see, cancel or disconnect them', async () => {
    const a = await accountWithPost('post4a');
    const b = await workspace('post4b');
    expect((await t.http().get('/v1/social/posts').set(b.as).expect(200)).body).toEqual([]);
    await t.http().post(`/v1/social/posts/${a.post.id}/cancel`).set(b.as).expect(404);
    await t.http().delete(`/v1/social/accounts/${a.account.id}`).set(b.as).expect(404);
  });
});

describe('hiring Social Media Staff', () => {
  it('only accepts accounts of its own workspace', async () => {
    const a = await workspace('hire1a');
    const b = await workspace('hire1b');
    t.social.facebook.accounts = [{ externalId: 'p', name: 'P', kind: 'page' }];
    const pending = (await signIn(a.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(a.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    const stranger = await t
      .http()
      .post('/v1/staff')
      .set(b.as)
      .send({ roleKey: 'social_media', displayName: 'Sam', settings: { accountIds: [account!.id] } })
      .expect(400);
    expect(stranger.body.errors[0].path).toBe('settings.accountIds');
    await t
      .http()
      .post('/v1/staff')
      .set(a.as)
      .send({ roleKey: 'social_media', displayName: 'Sam', settings: { accountIds: [account!.id], cadence: 2 } })
      .expect(201);
  });
});

describe('a new social media hire', () => {
  it('plans its first week straight away, and a person can ask for another plan without duplicates', async () => {
    const a = await workspace('first1');
    t.social.facebook.accounts = [{ externalId: 'fp', name: 'FP', kind: 'page' }];
    const pending = (await signIn(a.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(a.as)
        .send({ externalIds: ['fp'] })
        .expect(200)
    ).body as { id: string }[];
    const staff = (
      await t
        .http()
        .post('/v1/staff')
        .set(a.as)
        .send({ roleKey: 'social_media', displayName: 'Sam', settings: { accountIds: [account!.id] } })
        .expect(201)
    ).body as { id: string };

    const runs = () =>
      withTenant(db, { workspaceId: a.workspaceId, userId: null }, (m) =>
        m.query(`SELECT task_type, trigger FROM task_runs WHERE staff_id = $1 ORDER BY created_at`, [staff.id]),
      ) as Promise<{ task_type: string; trigger: string }[]>;
    expect(await runs()).toEqual([{ task_type: 'social_media.plan_week', trigger: 'person' }]);

    const run = (requestId: string) =>
      t.http().post(`/v1/staff/${staff.id}/tasks/social_media.plan_week/run`).set(a.as).send({ requestId });
    expect((await run('click-0001').expect(201)).body).toEqual({ queued: true });
    expect((await run('click-0001').expect(201)).body).toEqual({ queued: false });
    expect(await runs()).toHaveLength(2);

    // Only tasks a person may start: drafting from an article waits for an article.
    await t
      .http()
      .post(`/v1/staff/${staff.id}/tasks/social_media.draft_from_article/run`)
      .set(a.as)
      .send({ requestId: 'click-0002' })
      .expect(404);
  });
});

describe('networks that connect with a pasted login', () => {
  const connect = (as: Record<string, string>, network: string, credentials: Record<string, string>) =>
    t.http().post(`/v1/social/accounts/connect/${network}/credentials`).set(as).send({ credentials });

  it('lists them as ready, with the boxes to fill in', async () => {
    const { as } = await workspace('cred1');
    const list = (await t.http().get('/v1/social/networks').set(as).expect(200)).body as {
      network: string;
      auth: string;
      configured: boolean;
      fields: { name: string; hint: string }[];
    }[];
    expect(list.find((entry) => entry.network === 'telegram')).toMatchObject({
      auth: 'credentials',
      configured: true,
      fields: [expect.objectContaining({ name: 'token' })],
    });
    expect(list.find((entry) => entry.network === 'facebook')).toMatchObject({ auth: 'oauth', fields: [] });
  });

  it('saves the account, shows it without any secret, and connects it again without making a second one', async () => {
    const { as, workspaceId } = await workspace('cred2');
    t.social.telegram.accounts = [
      { externalId: 'did:plc:one', name: 'one.example', username: 'one.example', kind: 'profile' },
    ];
    const first = await connect(as, 'telegram', { token: 'secret-one' }).expect(200);
    expect(first.body).toEqual([expect.objectContaining({ network: 'telegram', name: 'one.example', health: 'ok' })]);
    expect(JSON.stringify(first.body)).not.toContain('secret-one');

    await connect(as, 'telegram', { token: 'secret-two' }).expect(200);
    const listed = (await t.http().get('/v1/social/accounts').set(as).expect(200)).body as { id: string }[];
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain('secret');

    // What is stored is encrypted, never the token as typed.
    const stored = await withTenant(db, { workspaceId, userId: null }, (m) =>
      m.find(ConnectedAccount, { where: { workspaceId } }),
    );
    expect(stored[0]!.secretEnc).not.toContain('secret');
  });

  it('refuses a login the network does not accept, with its words, and saves nothing', async () => {
    const { as } = await workspace('cred3');
    const response = await connect(as, 'telegram', { token: 'bad' }).expect(400);
    expect(response.body.errors).toEqual([{ path: 'credentials', message: 'The fixture refused that token.' }]);
    expect((await t.http().get('/v1/social/accounts').set(as).expect(200)).body).toEqual([]);
  });

  it('is only for networks without a sign-in page, and only for networks that exist', async () => {
    const { as } = await workspace('cred4');
    await connect(as, 'x', { token: 'a' }).expect(409);
    await connect(as, 'myspace', { token: 'a' }).expect(404);
    await t.http().post('/v1/social/accounts/connect/telegram/credentials').set(as).send({}).expect(400);
  });

  it('limits attempts, since each one calls another company’s server', async () => {
    const { as } = await workspace('cred5');
    for (let attempt = 0; attempt < 10; attempt += 1) await connect(as, 'telegram', { token: 'bad' }).expect(400);
    await connect(as, 'telegram', { token: 'bad' }).expect(429);
  });
});

describe('feeds', () => {
  async function hired(label: string) {
    const w = await workspace(label);
    t.social.facebook.accounts = [{ externalId: 'p', name: 'Northfield', kind: 'page' }];
    const pending = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    await t
      .http()
      .post('/v1/staff')
      .set(w.as)
      .send({ roleKey: 'social_media', displayName: 'Sam', settings: { accountIds: [account!.id], cadence: 2 } })
      .expect(201);
    return { ...w, account: account! };
  }
  const add = (as: Record<string, string>, body: Record<string, unknown>) =>
    t.http().post('/v1/social/feeds').set(as).send(body);

  it('adds a feed, lists it with its accounts, and refuses the same address twice', async () => {
    const w = await hired('feed1');
    const body = { url: 'https://blog.example.com/feed.xml', accountIds: [w.account.id] };
    const created = await add(w.as, body).expect(201);
    expect(created.body).toMatchObject({ queued: 1 });
    const list = (await t.http().get('/v1/social/feeds').set(w.as).expect(200)).body as Record<string, unknown>[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ url: body.url, state: 'active', accountIds: [w.account.id], articles: [] });
    await add(w.as, body).expect(409);
  });

  it('refuses an address that is not a feed, naming the box, and saves nothing', async () => {
    const w = await hired('feed2');
    const response = await add(w.as, { url: 'https://example.com/not-a-feed', accountIds: [w.account.id] }).expect(400);
    expect(response.body.errors[0]).toMatchObject({ path: 'url' });
    expect((await t.http().get('/v1/social/feeds').set(w.as).expect(200)).body).toEqual([]);
  });

  it('only accepts web addresses and accounts of its own workspace', async () => {
    const a = await hired('feed3a');
    const b = await hired('feed3b');
    await add(a.as, { url: 'file:///etc/passwd', accountIds: [a.account.id] }).expect(400);
    await add(a.as, { url: 'https://blog.example.com/feed', accountIds: [] }).expect(400);
    const stranger = await add(b.as, { url: 'https://blog.example.com/feed', accountIds: [a.account.id] }).expect(400);
    expect(stranger.body.errors[0].path).toBe('accountIds');
  });

  it('needs a Social Media Staff member to write the posts', async () => {
    const w = await workspace('feed4');
    t.social.facebook.accounts = [{ externalId: 'p', name: 'P', kind: 'page' }];
    const pending = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    await add(w.as, { url: 'https://blog.example.com/feed', accountIds: [account!.id] }).expect(409);
  });

  it('pauses, resumes, checks and removes a feed, and another workspace cannot touch it', async () => {
    const w = await hired('feed5');
    const other = await hired('feed5b');
    const { id } = (await add(w.as, { url: 'https://blog.example.com/a.xml', accountIds: [w.account.id] }).expect(201))
      .body as { id: string };

    await t.http().patch(`/v1/social/feeds/${id}`).set(other.as).send({ paused: true }).expect(404);
    await t.http().delete(`/v1/social/feeds/${id}`).set(other.as).expect(404);

    await t.http().patch(`/v1/social/feeds/${id}`).set(w.as).send({ paused: true }).expect(200);
    await t.http().post(`/v1/social/feeds/${id}/check`).set(w.as).expect(409);
    await t.http().patch(`/v1/social/feeds/${id}`).set(w.as).send({ paused: false }).expect(200);
    const checked = await t.http().post(`/v1/social/feeds/${id}/check`).set(w.as).expect(200);
    expect(checked.body).toMatchObject({ queued: 1, state: 'active' });
    await t.http().patch(`/v1/social/feeds/${id}`).set(w.as).send({}).expect(400);

    await t.http().delete(`/v1/social/feeds/${id}`).set(w.as).expect(204);
    expect((await t.http().get('/v1/social/feeds').set(w.as).expect(200)).body).toEqual([]);
  });
});

describe('Threads removing our access', () => {
  const sign = (userId: string, secret = 'threads-test-secret') => {
    const payload = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: userId })).toString('base64url');
    return `${createHmac('sha256', secret).update(payload).digest('base64url')}.${payload}`;
  };
  async function threadsAccount(label: string) {
    const w = await workspace(label);
    const externalId = `th-${uuidv7()}`;
    const account = await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
      m.save(
        m.create(ConnectedAccount, {
          workspaceId: w.workspaceId,
          network: 'threads',
          externalId,
          name: '@northfield',
          username: 'northfield',
          parentExternalId: null,
          secretEnc: 'placeholder',
          tokenExpiresAt: null,
          scopes: [],
          health: 'ok',
          healthReason: null,
          lastCheckedAt: null,
          metadata: {},
        }),
      ),
    );
    return { ...w, account, externalId };
  }
  const health = (workspaceId: string, id: string) =>
    withTenant(db, { workspaceId, userId: null }, (m) => m.findOneByOrFail(ConnectedAccount, { id }));
  const call = (path: string, signed: string) =>
    t.http().post(`/v1/social/threads/${path}`).type('form').send({ signed_request: signed });

  it('disconnects the account when Threads says the person removed the app', async () => {
    const w = await threadsAccount('revoke1');
    await call('deauthorize', sign(w.externalId)).expect(200);
    const after = await health(w.workspaceId, w.account.id);
    expect(after.health).toBe('broken');
    expect(after.healthReason).toMatch(/removed this app's access/);
    expect(after.secretEnc).not.toBe('placeholder');
  });

  it('answers a deletion request with a page and a code, and removes the connection', async () => {
    const w = await threadsAccount('revoke2');
    const response = await call('data-deletion', sign(w.externalId)).expect(200);
    expect(response.body.confirmation_code).toMatch(/^[\w-]{16}$/);
    expect(response.body.url).toContain(`/data-deletion?code=${response.body.confirmation_code}`);
    expect((await health(w.workspaceId, w.account.id)).healthReason).toMatch(/asked the network to delete/);
  });

  it('ignores a message that is not signed with the Threads secret, and leaves the account alone', async () => {
    const w = await threadsAccount('revoke3');
    await call('deauthorize', sign(w.externalId, 'someone-elses-secret')).expect(400);
    await call('deauthorize', 'not-a-signed-request').expect(400);
    await t.http().post('/v1/social/threads/deauthorize').send({}).expect(400);
    expect((await health(w.workspaceId, w.account.id)).health).toBe('ok');
  });

  it('does nothing, quietly, for a person we never connected', async () => {
    await call('deauthorize', sign('nobody-we-know')).expect(200);
  });
});

describe('sign-offs', () => {
  it('are saved per account in the staff settings, and kept when other settings change', async () => {
    const w = await workspace('sig1');
    t.social.facebook.accounts = [{ externalId: 'p', name: 'Northfield', kind: 'page' }];
    const pending = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    const staff = (
      await t
        .http()
        .post('/v1/staff')
        .set(w.as)
        .send({ roleKey: 'social_media', displayName: 'Sam', settings: { accountIds: [account!.id] } })
        .expect(201)
    ).body as { id: string };
    const patch = (settings: Record<string, unknown>) =>
      t.http().patch(`/v1/staff/${staff.id}/settings`).set(w.as).send({ settings });

    await patch({ signatures: { [account!.id]: '— Team Northfield' } }).expect(200);
    await patch({ cadence: 5 }).expect(200);
    const list = (await t.http().get('/v1/staff').set(w.as).expect(200)).body as {
      settings: { signatures: Record<string, string>; cadence: number };
    }[];
    expect(list[0]!.settings).toMatchObject({ cadence: 5, signatures: { [account!.id]: '— Team Northfield' } });

    // How the staff member drafts: a tag for its drafts and up to three replies.
    await patch({ chainReplies: 2, draftTagId: null }).expect(200);
    await patch({ chainReplies: 4 }).expect(400);
    await patch({ draftTagId: 'not-a-tag' }).expect(400);
    // Too long, or not tied to an account id, is refused.
    await patch({ signatures: { [account!.id]: 'x'.repeat(301) } }).expect(400);
    await patch({ signatures: { 'not-an-account': 'hi' } }).expect(400);
  });
});

describe('writing a post by hand', () => {
  async function ready(label: string, networks: ('facebook' | 'x' | 'instagram')[] = ['facebook']) {
    const w = await workspace(label);
    const accounts: Record<string, string> = {};
    for (const network of networks) {
      t.social[network].accounts = [{ externalId: `${network}-1`, name: `${network} page`, kind: 'page' }];
      const pending = (await signIn(w.as, network)).landed.searchParams.get('pending')!;
      const [account] = (
        await t
          .http()
          .post(`/v1/social/pending/${pending}/select`)
          .set(w.as)
          .send({ externalIds: [`${network}-1`] })
          .expect(200)
      ).body as { id: string }[];
      accounts[network] = account!.id;
    }
    await t
      .http()
      .post('/v1/staff')
      .set(w.as)
      .send({ roleKey: 'social_media', displayName: 'Sam', settings: { accountIds: Object.values(accounts) } })
      .expect(201);
    return { ...w, accounts };
  }
  const post = (as: Record<string, string>, body: Record<string, unknown>) =>
    t
      .http()
      .post('/v1/social/posts')
      .set(as)
      .send({ requestId: uuidv7(), body: 'Hello from us', ...body });
  const calendar = async (as: Record<string, string>) =>
    (await t.http().get('/v1/social/posts').set(as).expect(200)).body as {
      body: string;
      createdBy: string | null;
      scheduledFor: string;
      state: string;
    }[];

  it('queues the post now for every ticked account, marked as written by the person', async () => {
    const w = await ready('compose1', ['facebook', 'x']);
    const response = await post(w.as, { accountIds: Object.values(w.accounts) }).expect(201);
    expect(response.body).toHaveLength(2);
    const posts = await calendar(w.as);
    expect(posts).toHaveLength(2);
    expect(posts.every((item) => item.state === 'scheduled' && item.createdBy)).toBe(true);
    expect(Math.abs(new Date(posts[0]!.scheduledFor).getTime() - Date.now())).toBeLessThan(60_000);
  });

  it('makes one post however many times the same form is sent', async () => {
    const w = await ready('compose2');
    const requestId = uuidv7();
    const body = { requestId, accountIds: [w.accounts.facebook] };
    await post(w.as, body).expect(201);
    const again = await post(w.as, body).expect(201);
    expect(again.body[0].queued).toBe(false);
    expect(await calendar(w.as)).toHaveLength(1);
  });

  it('keeps the time the person chose, in the workspace time zone', async () => {
    const w = await ready('compose3');
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    await post(w.as, { accountIds: [w.accounts.facebook], scheduledLocal: `${future}T09:30` }).expect(201);
    expect((await calendar(w.as))[0]!.scheduledFor).toBe(`${future}T09:30:00.000Z`);
  });

  it('refuses a post that does not fit one of the accounts, naming it, and queues nothing for any', async () => {
    const w = await ready('compose4', ['facebook', 'x']);
    const response = await post(w.as, { accountIds: Object.values(w.accounts), body: 'a'.repeat(300) }).expect(400);
    expect(response.body.errors).toEqual([
      { path: 'body', message: expect.stringMatching(/x page: It is 20 characters over the 280/) },
    ]);
    expect(await calendar(w.as)).toEqual([]);
  });

  it('asks for the picture Instagram needs', async () => {
    const w = await ready('compose5', ['instagram']);
    const refused = await post(w.as, { accountIds: [w.accounts.instagram] }).expect(400);
    expect(refused.body.errors[0].message).toMatch(/Instagram posts need a picture or a video/);
    await post(w.as, { accountIds: [w.accounts.instagram], mediaUrls: ['https://cdn.example.com/a.jpg'] }).expect(201);
  });

  it('refuses a time that has passed, an empty post, a stranger’s account and a broken account', async () => {
    const w = await ready('compose6');
    const other = await ready('compose6b');
    const body = { accountIds: [w.accounts.facebook] };
    await post(w.as, { ...body, scheduledLocal: '2020-01-01T09:00' }).expect(400);
    await post(w.as, { ...body, body: '   ' }).expect(400);
    await post(w.as, { accountIds: [other.accounts.facebook] }).expect(400);
    await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
      m.update(ConnectedAccount, { id: w.accounts.facebook }, { health: 'broken', healthReason: 'Disconnected.' }),
    );
    const refused = await post(w.as, body).expect(400);
    expect(refused.body.errors[0].message).toMatch(/needs to be reconnected/);
  });

  it('queues a chain of replies with the post, and shows how many are to follow', async () => {
    const w = await ready('chain1', ['facebook', 'x']);
    await post(w.as, { accountIds: Object.values(w.accounts), followUps: ['Part two', 'Part three'] }).expect(201);
    const posts = (await t.http().get('/v1/social/posts').set(w.as).expect(200)).body as {
      followUps: string[];
      followUpsSent: number;
    }[];
    expect(posts).toHaveLength(2);
    expect(posts.every((p) => p.followUps.join('|') === 'Part two|Part three' && p.followUpsSent === 0)).toBe(true);
  });

  it('refuses a chain with a part that is too long for an account, naming the part, and queues nothing', async () => {
    const w = await ready('chain2', ['x']);
    const refused = await post(w.as, { accountIds: [w.accounts.x], followUps: ['Fine', 'a'.repeat(300)] }).expect(400);
    expect(refused.body.errors).toEqual([
      { path: 'followUps', message: expect.stringMatching(/x page, part 3: It is 20 characters over the 280/) },
    ]);
    expect(await calendar(w.as)).toEqual([]);
    await post(w.as, { accountIds: [w.accounts.x], followUps: Array(10).fill('too many') }).expect(400);
    await post(w.as, { accountIds: [w.accounts.x], followUps: ['   '] }).expect(400);
  });

  it('refuses a chain on an account whose network cannot reply', async () => {
    const w = await ready('chain3', ['instagram']);
    Object.defineProperty(t.social.instagram, 'addComment', { value: undefined, configurable: true });
    try {
      const refused = await post(w.as, {
        accountIds: [w.accounts.instagram],
        mediaUrls: ['https://cdn.example.com/a.jpg'],
        followUps: ['Part two'],
      }).expect(400);
      expect(refused.body.errors[0].message).toMatch(/cannot post a chain of replies/);
    } finally {
      delete (t.social.instagram as unknown as Record<string, unknown>).addComment;
    }
  });

  it('makes a post repeat: saves the rule and makes the next four weeks of posts, which the rule list shows', async () => {
    const w = await ready('repeat1');
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const response = await post(w.as, {
      accountIds: [w.accounts.facebook],
      scheduledLocal: `${tomorrow}T09:00`,
      repeat: { kind: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6], everyWeeks: 1 },
    }).expect(201);
    expect(response.body).toMatchObject({ scheduleId: expect.any(String), made: 28 });
    const posts = await calendar(w.as);
    expect(posts).toHaveLength(28);
    expect(posts[0]!.scheduledFor).toBe(`${tomorrow}T09:00:00.000Z`);

    const rules = (await t.http().get('/v1/social/schedules').set(w.as).expect(200)).body as {
      id: string;
      state: string;
      next: string[];
    }[];
    expect(rules).toHaveLength(1);
    expect(rules[0]!.next).toHaveLength(3);
    await t.http().patch(`/v1/social/schedules/${rules[0]!.id}`).set(w.as).send({ paused: true }).expect(200);
    await t.http().delete(`/v1/social/schedules/${rules[0]!.id}`).set(w.as).expect(204);
    // The posts already made stay on the calendar.
    expect(await calendar(w.as)).toHaveLength(28);
    await t.http().delete(`/v1/social/schedules/${rules[0]!.id}`).set(w.as).expect(404);
  });

  it('needs the first date, a real rule, and the same checks as any post, before it saves a repeat', async () => {
    const w = await ready('repeat2', ['x']);
    const base = { accountIds: [w.accounts.x], repeat: { kind: 'monthly_day', dayOfMonth: 15 } };
    const missing = await post(w.as, base).expect(400);
    expect(missing.body.errors[0].path).toBe('scheduledLocal');
    await post(w.as, { ...base, scheduledLocal: '2030-01-01T09:00', repeat: { kind: 'weekly', weekdays: [] } }).expect(
      400,
    );
    await post(w.as, {
      ...base,
      scheduledLocal: '2030-01-01T09:00',
      repeat: { kind: 'monthly_day', dayOfMonth: 40 },
    }).expect(400);
    const tooLong = await post(w.as, { ...base, scheduledLocal: '2030-01-01T09:00', body: 'a'.repeat(300) }).expect(
      400,
    );
    expect(tooLong.body.errors[0].message).toMatch(/over the 280/);
    expect((await t.http().get('/v1/social/schedules').set(w.as).expect(200)).body).toEqual([]);
  });

  describe('changing a post before it goes out', () => {
    const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const queued = async (w: Awaited<ReturnType<typeof ready>>, network: 'facebook' | 'x' = 'facebook') => {
      await post(w.as, {
        accountIds: [w.accounts[network]!],
        scheduledLocal: `${later(3)}T09:00`,
        body: 'Original words',
      }).expect(201);
      return (await t.http().get('/v1/social/posts').set(w.as).expect(200)).body[0] as {
        id: string;
        updatedAt: string;
      };
    };
    const edit = (w: { as: Record<string, string> }, id: string, body: Record<string, unknown>) =>
      t.http().patch(`/v1/social/posts/${id}`).set(w.as).send(body);

    it('changes the words and the time, and moves the publish time with it', async () => {
      const w = await ready('edit1');
      const original = await queued(w);
      const saved = await edit(w, original.id, {
        expectedUpdatedAt: original.updatedAt,
        body: 'Better words',
        scheduledLocal: `${later(5)}T14:30`,
      }).expect(200);
      expect(saved.body.scheduledFor).toBe(`${later(5)}T14:30:00.000Z`);
      const [after] = (await t.http().get('/v1/social/posts').set(w.as).expect(200)).body as {
        body: string;
        publish: { notBefore: string };
      }[];
      expect(after).toMatchObject({ body: 'Better words' });
      expect(after!.publish.notBefore).toBe(`${later(5)}T14:30:00.000Z`);
    });

    it('moves a post to another day by exact time, as a drag on the calendar does', async () => {
      const w = await ready('edit2');
      const original = await queued(w);
      const target = `${later(6)}T09:00:00.000Z`;
      await edit(w, original.id, { expectedUpdatedAt: original.updatedAt, scheduledFor: target }).expect(200);
      expect(
        ((await t.http().get('/v1/social/posts').set(w.as).expect(200)).body[0] as { scheduledFor: string })
          .scheduledFor,
      ).toBe(target);
    });

    it('refuses an edit made from an old copy, so one change never overwrites another', async () => {
      const w = await ready('edit3');
      const original = await queued(w);
      await edit(w, original.id, { expectedUpdatedAt: original.updatedAt, body: 'First edit' }).expect(200);
      const stale = await edit(w, original.id, { expectedUpdatedAt: original.updatedAt, body: 'Second edit' }).expect(
        409,
      );
      expect(stale.body.title).toMatch(/changed after you opened it/);
      expect(((await t.http().get('/v1/social/posts').set(w.as).expect(200)).body[0] as { body: string }).body).toBe(
        'First edit',
      );
    });

    it('refuses a post that is being sent or has gone out', async () => {
      const w = await ready('edit4');
      const original = await queued(w);
      await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
        m.update(PublishIntent, { workspaceId: w.workspaceId }, { state: 'sending' }),
      );
      await edit(w, original.id, { expectedUpdatedAt: original.updatedAt, body: 'Too late' }).expect(409);
    });

    it('runs the same checks as a new post, and refuses an empty change or a time that has passed', async () => {
      const w = await ready('edit5', ['x']);
      const original = await queued(w, 'x');
      const tooLong = await edit(w, original.id, {
        expectedUpdatedAt: original.updatedAt,
        body: 'a'.repeat(300),
      }).expect(400);
      expect(tooLong.body.errors[0].message).toMatch(/over the 280/);
      await edit(w, original.id, { expectedUpdatedAt: original.updatedAt, scheduledLocal: '2020-01-01T09:00' }).expect(
        400,
      );
      await edit(w, original.id, { expectedUpdatedAt: original.updatedAt }).expect(400);
      await edit(w, original.id, { expectedUpdatedAt: 'yesterday', body: 'x' }).expect(400);
    });

    it('cannot reach a post in another workspace', async () => {
      const w = await ready('edit6');
      const other = await ready('edit6b');
      const original = await queued(w);
      await edit(other, original.id, { expectedUpdatedAt: original.updatedAt, body: 'Mine now' }).expect(404);
    });
  });

  it('needs a Social Media Staff member, since posts go out under theirs', async () => {
    const w = await workspace('compose7');
    t.social.facebook.accounts = [{ externalId: 'p', name: 'P', kind: 'page' }];
    const pending = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    await post(w.as, { accountIds: [account!.id] }).expect(409);
  });
});

describe('colour tags and post templates', () => {
  async function ready(label: string) {
    const w = await workspace(label);
    t.social.facebook.accounts = [{ externalId: 'p', name: 'Northfield', kind: 'page' }];
    const pending = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    await t
      .http()
      .post('/v1/staff')
      .set(w.as)
      .send({ roleKey: 'social_media', displayName: 'Sam', settings: { accountIds: [account!.id] } })
      .expect(201);
    return { ...w, account: account! };
  }
  const tag = (as: Record<string, string>, name: string, colour = 'blue') =>
    t.http().post('/v1/social/tags').set(as).send({ name, colour });

  it('keeps tags with one colour from the fixed set, one name each, and counts the posts that carry them', async () => {
    const w = await ready('tag1');
    const launch = (await tag(w.as, 'Launch', 'amber').expect(201)).body as { id: string };
    await tag(w.as, 'launch', 'red').expect(409);
    await tag(w.as, 'Odd', 'chartreuse').expect(400);
    await tag(w.as, '   ', 'blue').expect(400);
    await t
      .http()
      .post('/v1/social/posts')
      .set(w.as)
      .send({ requestId: uuidv7(), accountIds: [w.account.id], body: 'Hi', tagId: launch.id })
      .expect(201);
    const list = (await t.http().get('/v1/social/tags').set(w.as).expect(200)).body as {
      name: string;
      posts: number;
    }[];
    expect(list).toEqual([expect.objectContaining({ name: 'Launch', colour: 'amber', posts: 1 })]);
    await t
      .http()
      .patch(`/v1/social/tags/${launch.id}`)
      .set(w.as)
      .send({ name: 'Launches', colour: 'green' })
      .expect(200);
  });

  it('shows the tag on the calendar, filters by it, and lets a staff draft be tagged afterwards', async () => {
    const w = await ready('tag2');
    const a = (await tag(w.as, 'Offers', 'teal').expect(201)).body as { id: string };
    const b = (await tag(w.as, 'News', 'pink').expect(201)).body as { id: string };
    const send = (body: string, tagId?: string) =>
      t
        .http()
        .post('/v1/social/posts')
        .set(w.as)
        .send({ requestId: uuidv7(), accountIds: [w.account.id], body, tagId })
        .expect(201);
    await send('One', a.id);
    await send('Two', b.id);
    await send('Three');
    const all = (await t.http().get('/v1/social/posts').set(w.as).expect(200)).body as { body: string; tag: unknown }[];
    expect(all).toHaveLength(3);
    const offers = (await t.http().get('/v1/social/posts').query({ tag: a.id }).set(w.as).expect(200)).body as {
      body: string;
      tag: { name: string; colour: string };
    }[];
    expect(offers.map((p) => [p.body, p.tag.name, p.tag.colour])).toEqual([['One', 'Offers', 'teal']]);

    const untagged = all.find((p) => p.tag === null) as unknown as { id: string };
    await t.http().patch(`/v1/social/posts/${untagged.id}/tag`).set(w.as).send({ tagId: b.id }).expect(200);
    expect(
      ((await t.http().get('/v1/social/posts').query({ tag: b.id }).set(w.as).expect(200)).body as unknown[]).length,
    ).toBe(2);
    await t.http().patch(`/v1/social/posts/${untagged.id}/tag`).set(w.as).send({ tagId: null }).expect(200);
    await t.http().get('/v1/social/posts').query({ tag: 'not-a-uuid' }).set(w.as).expect(400);
  });

  it('deleting a tag keeps its posts, without the tag, and another workspace cannot use it', async () => {
    const w = await ready('tag3');
    const other = await ready('tag3b');
    const gone = (await tag(w.as, 'Temp', 'gray').expect(201)).body as { id: string };
    await t
      .http()
      .post('/v1/social/posts')
      .set(w.as)
      .send({ requestId: uuidv7(), accountIds: [w.account.id], body: 'Hi', tagId: gone.id })
      .expect(201);
    await t
      .http()
      .post('/v1/social/posts')
      .set(other.as)
      .send({ requestId: uuidv7(), accountIds: [other.account.id], body: 'Hi', tagId: gone.id })
      .expect(400);
    await t.http().delete(`/v1/social/tags/${gone.id}`).set(other.as).expect(404);
    await t.http().delete(`/v1/social/tags/${gone.id}`).set(w.as).expect(204);
    const posts = (await t.http().get('/v1/social/posts').set(w.as).expect(200)).body as { tag: unknown }[];
    expect(posts).toHaveLength(1);
    expect(posts[0]!.tag).toBeNull();
  });

  it('saves, lists, edits and deletes templates, with their usual accounts and tag', async () => {
    const w = await ready('tpl1');
    const labelled = (await tag(w.as, 'Tips', 'purple').expect(201)).body as { id: string };
    const body = {
      name: 'Friday tip',
      body: 'Tip of the week: {{tip}}',
      linkUrl: 'https://northfield.test/tips',
      accountIds: [w.account.id],
      tagId: labelled.id,
    };
    const created = (await t.http().post('/v1/social/templates').set(w.as).send(body).expect(201)).body as {
      id: string;
    };
    await t
      .http()
      .post('/v1/social/templates')
      .set(w.as)
      .send({ ...body, name: 'friday TIP' })
      .expect(409);
    await t
      .http()
      .patch(`/v1/social/templates/${created.id}`)
      .set(w.as)
      .send({ ...body, body: 'New words' })
      .expect(200);
    const list = (await t.http().get('/v1/social/templates').set(w.as).expect(200)).body as Record<string, unknown>[];
    expect(list).toEqual([
      expect.objectContaining({
        name: 'Friday tip',
        body: 'New words',
        tagId: labelled.id,
        accountIds: [w.account.id],
      }),
    ]);
    // Removing the tag leaves the template without one.
    await t.http().delete(`/v1/social/tags/${labelled.id}`).set(w.as).expect(204);
    expect(
      ((await t.http().get('/v1/social/templates').set(w.as).expect(200)).body as { tagId: string | null }[])[0]!.tagId,
    ).toBeNull();
    await t.http().delete(`/v1/social/templates/${created.id}`).set(w.as).expect(204);
    await t.http().delete(`/v1/social/templates/${created.id}`).set(w.as).expect(404);
  });

  it('refuses a template with an account or tag that is not the workspace’s, or no text', async () => {
    const w = await ready('tpl2');
    const other = await ready('tpl2b');
    const base = { name: 'T', body: 'Hello', accountIds: [] as string[] };
    await t
      .http()
      .post('/v1/social/templates')
      .set(w.as)
      .send({ ...base, accountIds: [other.account.id] })
      .expect(400);
    await t
      .http()
      .post('/v1/social/templates')
      .set(w.as)
      .send({ ...base, tagId: uuidv7() })
      .expect(400);
    await t
      .http()
      .post('/v1/social/templates')
      .set(w.as)
      .send({ ...base, body: '  ' })
      .expect(400);
    // Templates are private to their workspace.
    await t.http().post('/v1/social/templates').set(w.as).send(base).expect(201);
    expect((await t.http().get('/v1/social/templates').set(other.as).expect(200)).body).toEqual([]);
  });
});

describe('Facebook and Instagram removing our access', () => {
  const sign = (userId: string, secret = 'meta-test-secret') => {
    const payload = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: userId })).toString('base64url');
    return `${createHmac('sha256', secret).update(payload).digest('base64url')}.${payload}`;
  };
  const add = (workspaceId: string, network: 'facebook' | 'instagram', metaUserId: string) =>
    withTenant(db, { workspaceId, userId: null }, (m) =>
      m.save(
        m.create(ConnectedAccount, {
          workspaceId,
          network,
          externalId: `${network}-${uuidv7()}`,
          name: `${network} page`,
          username: null,
          parentExternalId: null,
          secretEnc: 'placeholder',
          tokenExpiresAt: null,
          scopes: [],
          health: 'ok',
          healthReason: null,
          lastCheckedAt: null,
          metadata: { metaUserId },
        }),
      ),
    );
  const state = (workspaceId: string, id: string) =>
    withTenant(db, { workspaceId, userId: null }, (m) => m.findOneByOrFail(ConnectedAccount, { id }));
  const call = (path: string, signed: string) =>
    t.http().post(`/v1/social/meta/${path}`).type('form').send({ signed_request: signed });

  it('disconnects every Page and Instagram account that person brought, and only theirs', async () => {
    const w = await workspace('meta1');
    const person = `fb-${uuidv7()}`;
    const page = await add(w.workspaceId, 'facebook', person);
    const insta = await add(w.workspaceId, 'instagram', person);
    const other = await add(w.workspaceId, 'facebook', `fb-${uuidv7()}`);
    await call('deauthorize', sign(person)).expect(200);
    for (const account of [page, insta]) {
      const after = await state(w.workspaceId, account.id);
      expect(after.health).toBe('broken');
      expect(after.healthReason).toMatch(/removed this app's access/);
    }
    expect((await state(w.workspaceId, other.id)).health).toBe('ok');
  });

  it('answers a deletion request with a page and a code, and removes the connection', async () => {
    const w = await workspace('meta2');
    const person = `fb-${uuidv7()}`;
    const page = await add(w.workspaceId, 'facebook', person);
    const response = await call('data-deletion', sign(person)).expect(200);
    expect(response.body.url).toContain(`/data-deletion?code=${response.body.confirmation_code}`);
    expect((await state(w.workspaceId, page.id)).healthReason).toMatch(/asked the network to delete/);
  });

  it('ignores a message signed with another app’s secret, and a route for an app we do not have', async () => {
    const w = await workspace('meta3');
    const person = `fb-${uuidv7()}`;
    const page = await add(w.workspaceId, 'facebook', person);
    await call('deauthorize', sign(person, 'threads-test-secret')).expect(400);
    await t
      .http()
      .post('/v1/social/myspace/deauthorize')
      .type('form')
      .send({ signed_request: sign(person) })
      .expect(404);
    expect((await state(w.workspaceId, page.id)).health).toBe('ok');
  });
});

describe('follower stats', () => {
  async function withAccount(label: string) {
    const w = await workspace(label);
    t.social.facebook.accounts = [{ externalId: 'p', name: 'Northfield', kind: 'page' }];
    const pending = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    return { ...w, account: account! };
  }
  const record = (
    workspaceId: string,
    accountId: string,
    daysAgo: number,
    followers: number,
    reach: number | null = null,
  ) =>
    withTenant(db, { workspaceId, userId: null }, (m) =>
      m.query(
        `INSERT INTO account_stats (id, workspace_id, account_id, day, followers, reach)
         VALUES ($1, $2, $3, (now() AT TIME ZONE 'UTC')::date - $4::int, $5, $6)`,
        [uuidv7(), workspaceId, accountId, daysAgo, followers, reach],
      ),
    );

  it('gives each account its numbers oldest first, where it stands now, and the change over the window', async () => {
    const w = await withAccount('stat1');
    await record(w.workspaceId, w.account.id, 20, 200);
    await record(w.workspaceId, w.account.id, 10, 210);
    await record(w.workspaceId, w.account.id, 0, 230);
    await record(w.workspaceId, w.account.id, 60, 100);
    const month = (await t.http().get('/v1/social/stats').set(w.as).expect(200)).body as {
      accountId: string;
      series: { followers: number }[];
      followers: number;
      change: number;
      changePct: number;
    }[];
    expect(month).toHaveLength(1);
    expect(month[0]).toMatchObject({ accountId: w.account.id, followers: 230, change: 30, changePct: 15 });
    expect(month[0]!.series.map((p) => p.followers)).toEqual([200, 210, 230]);
    const quarter = (await t.http().get('/v1/social/stats').query({ days: '90' }).set(w.as).expect(200)).body as {
      change: number;
    }[];
    expect(quarter[0]!.change).toBe(130);
  });

  it('adds up the reach the network gave over the window, and says nothing when it never gave any', async () => {
    const w = await withAccount('stat3');
    await record(w.workspaceId, w.account.id, 10, 200, 1000);
    await record(w.workspaceId, w.account.id, 5, 210, null);
    await record(w.workspaceId, w.account.id, 0, 230, 250);
    const [month] = (await t.http().get('/v1/social/stats').set(w.as).expect(200)).body as { reach: number | null }[];
    expect(month!.reach).toBe(1250);
    const quiet = await withAccount('stat4');
    await record(quiet.workspaceId, quiet.account.id, 3, 40);
    const [none] = (await t.http().get('/v1/social/stats').set(quiet.as).expect(200)).body as {
      reach: number | null;
    }[];
    expect(none!.reach).toBeNull();
  });

  it('shows nothing for an account with no captures, and keeps one workspace’s numbers from another', async () => {
    const a = await withAccount('stat2a');
    const b = await withAccount('stat2b');
    await record(a.workspaceId, a.account.id, 1, 50);
    expect((await t.http().get('/v1/social/stats').set(b.as).expect(200)).body).toEqual([]);
    expect(((await t.http().get('/v1/social/stats').set(a.as).expect(200)).body as unknown[]).length).toBe(1);
  });
});

describe('saved @mentions', () => {
  async function ready(label: string, connect = true) {
    const w = await workspace(label);
    if (connect) {
      t.social.telegram.accounts = [{ externalId: 'chan', name: 'Channel', kind: 'organization' }];
      await t
        .http()
        .post('/v1/social/accounts/connect/telegram/credentials')
        .set(w.as)
        .send({ credentials: { token: 'ok' } })
        .expect(200);
    }
    await t
      .http()
      .post('/v1/staff')
      .set(w.as)
      .send({ roleKey: 'social_media', displayName: 'Sam', settings: {} })
      .expect(201);
    return w;
  }
  const add = (as: Record<string, string>, body: Record<string, unknown>) =>
    t.http().post('/v1/social/mentions').set(as).send(body);

  it('saves an account the network confirms, and marks it verified', async () => {
    const w = await ready('men1');
    const saved = (await add(w.as, { network: 'telegram', handle: '@northfield_news' }).expect(201)).body;
    expect(saved).toEqual({
      network: 'telegram',
      handle: 'northfield_news',
      name: 'northfield_news (fixture)',
      verified: true,
    });
    expect((await t.http().get('/v1/social/mentions').set(w.as).expect(200)).body).toEqual([saved]);
    // The guardrail reads it from the staff settings.
    const staff = (await t.http().get('/v1/staff').set(w.as).expect(200)).body as {
      settings: { mentions: unknown[] };
    }[];
    expect(staff[0]!.settings.mentions).toHaveLength(1);
  });

  it('refuses an account the network says does not exist, and one already saved', async () => {
    const w = await ready('men2');
    const ghost = await add(w.as, { network: 'telegram', handle: 'ghost' }).expect(400);
    expect(ghost.body.errors[0].path).toBe('handle');
    await add(w.as, { network: 'telegram', handle: 'real_one' }).expect(201);
    await add(w.as, { network: 'telegram', handle: 'REAL_ONE' }).expect(409);
    expect((await t.http().get('/v1/social/mentions').set(w.as).expect(200)).body).toHaveLength(1);
  });

  it('saves it unverified, as the person’s word, when the workspace has no account on that network to check with', async () => {
    const w = await ready('men3', false);
    const saved = (await add(w.as, { network: 'telegram', handle: 'someone' }).expect(201)).body;
    expect(saved).toMatchObject({ verified: false, name: '' });
  });

  it('refuses a handle that is not a handle, needs a Social Media Staff member, and removes by network and handle', async () => {
    const w = await ready('men4');
    await add(w.as, { network: 'telegram', handle: 'two words' }).expect(400);
    await add(w.as, { network: 'myspace', handle: 'tom' }).expect(400);
    await add(w.as, { network: 'telegram', handle: 'keepme' }).expect(201);
    await t.http().delete('/v1/social/mentions/telegram/keepme').set(w.as).expect(204);
    await t.http().delete('/v1/social/mentions/telegram/keepme').set(w.as).expect(404);
    const bare = await workspace('men4b');
    await add(bare.as, { network: 'telegram', handle: 'nobody' }).expect(409);
  });

  it('keeps one workspace’s saved accounts from another', async () => {
    const a = await ready('men5a');
    const b = await ready('men5b');
    await add(a.as, { network: 'telegram', handle: 'only_a' }).expect(201);
    expect((await t.http().get('/v1/social/mentions').set(b.as).expect(200)).body).toEqual([]);
  });
});

describe('top posts and building on them', () => {
  async function ready(label: string) {
    const w = await workspace(label);
    t.social.facebook.accounts = [{ externalId: 'p', name: 'Northfield', kind: 'page' }];
    const pending = (await signIn(w.as)).landed.searchParams.get('pending')!;
    const [account] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(w.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    await t
      .http()
      .post('/v1/staff')
      .set(w.as)
      .send({ roleKey: 'social_media', displayName: 'Sam', settings: { accountIds: [account!.id] } })
      .expect(201);
    return { ...w, accountId: account!.id };
  }
  /** A post that went out `daysAgo` days ago; `metrics` left out means the network has not been asked yet. */
  const published = (
    w: { workspaceId: string; accountId: string },
    body: string,
    daysAgo: number,
    metrics?: Record<string, number>,
  ) =>
    withTenant(db, { workspaceId: w.workspaceId, userId: null }, async (m) => {
      const staff = await m.findOneByOrFail(StaffMember, { workspaceId: w.workspaceId });
      const at = new Date(Date.now() - daysAgo * 86_400_000);
      const saved = await m.save(
        m.create(SocialPost, {
          workspaceId: w.workspaceId,
          staffId: staff.id,
          accountId: w.accountId,
          body,
          linkUrl: null,
          firstComment: null,
          media: [],
          state: 'published',
          scheduledFor: at,
          publishedAt: at,
          externalPostId: `ext-${body}`,
          permalink: null,
        }),
      );
      if (metrics) {
        await m.query(
          `INSERT INTO social_metrics (id, workspace_id, post_id, capture, captured_at, metrics) VALUES ($1, $2, $3, '24h', now(), $4)`,
          [uuidv7(), w.workspaceId, saved.id, JSON.stringify(metrics)],
        );
      }
      return saved.id;
    });
  const top = async (as: Record<string, string>, query: Record<string, string> = {}) =>
    (await t.http().get('/v1/social/top-posts').query(query).set(as).expect(200)).body as {
      postId: string;
      body: string;
      engagement: number;
      reach: number | null;
    }[];

  it('ranks posts by likes, comments and shares, reads reach where the network gives it, and leaves out unmeasured ones', async () => {
    const w = await ready('top1');
    await published(w, 'quiet', 2, { reactions: 2 });
    await published(w, 'busy', 3, { likes: 10, comments: 4, shares: 1, impression_count: 900 });
    await published(w, 'x-style', 4, { like_count: 7, reply_count: 1, retweet_count: 1 });
    await published(w, 'unmeasured', 1);
    const ranked = await top(w.as);
    expect(ranked.map((row) => row.body)).toEqual(['busy', 'x-style', 'quiet']);
    expect(ranked.map((row) => row.engagement)).toEqual([15, 9, 2]);
    expect(ranked.map((row) => row.reach)).toEqual([900, null, null]);
  });

  it('only looks back as far as asked, and shows one workspace nothing of another', async () => {
    const a = await ready('top2a');
    const b = await ready('top2b');
    await published(a, 'old hit', 40, { likes: 99 });
    await published(a, 'recent', 3, { likes: 1 });
    expect((await top(a.as)).map((row) => row.body)).toEqual(['recent']);
    expect((await top(a.as, { days: '90' })).map((row) => row.body)).toEqual(['old hit', 'recent']);
    expect(await top(b.as)).toEqual([]);
  });

  it('asks the staff member for a draft, once however often the button is pressed, and never posts', async () => {
    const w = await ready('rep1');
    const id = await published(w, 'a hit', 2, { likes: 20 });
    const requestId = uuidv7();
    const first = await t.http().post(`/v1/social/posts/${id}/repurpose`).set(w.as).send({ requestId }).expect(200);
    expect(first.body).toEqual({ requested: 1, skipped: [] });
    await t.http().post(`/v1/social/posts/${id}/repurpose`).set(w.as).send({ requestId }).expect(200);
    const events = (await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) =>
      m.query(`SELECT payload FROM domain_events WHERE workspace_id = $1 AND type = 'post.repurpose_requested'`, [
        w.workspaceId,
      ]),
    )) as { payload: { postId: string; accountId: string } }[];
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({ postId: id, accountId: w.accountId });
    expect(await withTenant(db, { workspaceId: w.workspaceId, userId: null }, (m) => m.count(SocialPost))).toBe(1);
  });

  it('refuses a post that is not the workspace’s, an account that is not, and a request with no request id', async () => {
    const a = await ready('rep2a');
    const b = await ready('rep2b');
    const id = await published(a, 'mine', 2, { likes: 5 });
    await t.http().post(`/v1/social/posts/${id}/repurpose`).set(b.as).send({ requestId: uuidv7() }).expect(404);
    const stranger = await t
      .http()
      .post(`/v1/social/posts/${id}/repurpose`)
      .set(a.as)
      .send({ requestId: uuidv7(), accountIds: [b.accountId] })
      .expect(409);
    expect(JSON.stringify(stranger.body)).toMatch(/no longer connected/);
    await t.http().post(`/v1/social/posts/${id}/repurpose`).set(a.as).send({}).expect(400);
  });
});

describe('automations on own posts', () => {
  const rules = async (as: Record<string, string>) =>
    (await t.http().get('/v1/social/automations').set(as).expect(200)).body as {
      id: string;
      threshold: number;
      enabled: boolean;
      dailyCap: number;
      totalCap: number;
      accountIds: string[];
      drafted: number;
    }[];

  it('starts a rule switched off with sensible caps, and lets an admin change and remove it', async () => {
    const w = await workspace('auto1');
    const made = await t.http().post('/v1/social/automations').set(w.as).send({ threshold: 100 }).expect(201);
    expect(made.body.enabled).toBe(false);
    expect(await rules(w.as)).toMatchObject([
      { threshold: 100, enabled: false, dailyCap: 3, totalCap: 20, accountIds: [], drafted: 0 },
    ]);

    await t
      .http()
      .patch(`/v1/social/automations/${made.body.id}`)
      .set(w.as)
      .send({ enabled: true, threshold: 250, dailyCap: 1 })
      .expect(200);
    expect(await rules(w.as)).toMatchObject([{ threshold: 250, enabled: true, dailyCap: 1 }]);

    await t.http().delete(`/v1/social/automations/${made.body.id}`).set(w.as).expect(204);
    expect(await rules(w.as)).toEqual([]);
  });

  it('refuses a number or cap out of range, an empty change, and an account that is not the workspace’s', async () => {
    const a = await workspace('auto2a');
    const b = await workspace('auto2b');
    t.social.facebook.accounts = [{ externalId: 'p', name: 'Mine', kind: 'page' }];
    const pending = (await signIn(b.as)).landed.searchParams.get('pending')!;
    const [theirs] = (
      await t
        .http()
        .post(`/v1/social/pending/${pending}/select`)
        .set(b.as)
        .send({ externalIds: ['p'] })
        .expect(200)
    ).body as { id: string }[];
    const create = (body: Record<string, unknown>) => t.http().post('/v1/social/automations').set(a.as).send(body);
    await create({ threshold: 0 }).expect(400);
    await create({ threshold: 10, dailyCap: 99 }).expect(400);
    await create({ threshold: 10, totalCap: 0 }).expect(400);
    const stranger = await create({ threshold: 10, accountIds: [theirs!.id] }).expect(400);
    expect(stranger.body.errors[0].path).toBe('accountIds');
    const made = await create({ threshold: 10 }).expect(201);
    await t.http().patch(`/v1/social/automations/${made.body.id}`).set(a.as).send({}).expect(400);
  });

  it('keeps one workspace’s rules from another', async () => {
    const a = await workspace('auto3a');
    const b = await workspace('auto3b');
    const made = await t.http().post('/v1/social/automations').set(a.as).send({ threshold: 5 }).expect(201);
    expect(await rules(b.as)).toEqual([]);
    await t.http().patch(`/v1/social/automations/${made.body.id}`).set(b.as).send({ enabled: true }).expect(404);
    await t.http().delete(`/v1/social/automations/${made.body.id}`).set(b.as).expect(404);
    expect(await rules(a.as)).toHaveLength(1);
  });
});
