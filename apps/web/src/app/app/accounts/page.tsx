import {
  connectNetworkAction,
  disconnectAccountAction,
  removeAccountAction,
  removeMentionAction,
} from '@/app/actions/social';
import { apiOrRedirect } from '@/lib/api';
import { NETWORK_LABEL } from '@/lib/staff';
import { NetworkIcon } from '@/components/app/network-icon';
import { ViewToggle } from '@/components/app/view-toggle';
import { ConnectLoginForm, type LoginField } from './login-form';
import { MentionForm } from './mention-form';
import { ConfirmButton } from './remove-button';
import { PickAccountsForm } from './pick-form';
import { Sparkline } from '@/components/app/sparkline';
import { SignatureForm } from './signature-form';
import { SectionTabs } from '@/components/app/section-tabs';

export const metadata = { title: 'Social accounts' };

interface Account {
  id: string;
  network: string;
  name: string;
  username: string | null;
  health: 'ok' | 'degraded' | 'broken';
  healthReason: string | null;
}
interface Network {
  network: string;
  label: string;
  configured: boolean;
  /** `credentials` networks have no sign-in page: the person pastes a token, app password or webhook address. */
  auth: 'oauth' | 'credentials';
  fields: LoginField[];
}
interface Mention {
  network: string;
  handle: string;
  name: string;
  verified: boolean;
}
interface StaffRow {
  roleKey: string;
  settings: { signatures?: Record<string, string> };
}
interface Stat {
  accountId: string;
  series: { day: string; followers: number }[];
  followers: number;
  /** Times its posts were shown over the window, or null where the network never said. */
  reach: number | null;
  change: number;
  changePct: number | null;
}
interface Pending {
  network: string;
  accounts: { externalId: string; name: string; username?: string | null }[];
}

export default async function AccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ pending?: string; error?: string; view?: string }>;
}) {
  const { pending, error, view: viewParam } = await searchParams;
  const view = viewParam === 'list' ? 'list' : 'grid';
  const [accounts, networks, choice, staff, stats, mentions] = await Promise.all([
    apiOrRedirect<Account[]>('/social/accounts', '/app/accounts', { workspace: true }),
    apiOrRedirect<Network[]>('/social/networks', '/app/accounts', { workspace: true }),
    pending
      ? apiOrRedirect<Pending>(`/social/pending/${encodeURIComponent(pending)}`, '/app/accounts', { workspace: true })
      : null,
    apiOrRedirect<StaffRow[]>('/staff', '/app/accounts', { workspace: true }),
    apiOrRedirect<Stat[]>('/social/stats?days=30', '/app/accounts', { workspace: true }),
    apiOrRedirect<Mention[]>('/social/mentions', '/app/accounts', { workspace: true }),
  ]);
  const statOf = new Map((stats.ok ? stats.data : []).map((stat) => [stat.accountId, stat]));
  const signatures = (staff.ok ? staff.data.find((member) => member.roleKey === 'social_media') : null)?.settings
    .signatures;
  if (!accounts.ok) return <p className="text-danger">{accounts.problem.title}</p>;
  const usesLogin = new Set(
    networks.ok ? networks.data.filter((n) => n.auth === 'credentials').map((n) => n.network) : [],
  );
  const needsAttention = new Set(accounts.data.filter((account) => account.health !== 'ok').map((a) => a.network));

  const grid = view === 'grid';
  const hrefs = { grid: '/app/accounts', list: '/app/accounts?view=list' };
  const listClass = grid ? 'grid gap-4 sm:grid-cols-2 xl:grid-cols-3' : 'card divide-y divide-line-soft';
  const itemClass = grid ? 'card flex flex-col gap-4 p-5' : 'flex flex-wrap items-center gap-4 px-5 py-4';
  const stateOf = (account: Account) =>
    account.health === 'ok'
      ? { label: 'Connected', pill: 'pill pill-ok', connected: true }
      : account.health === 'degraded'
        ? { label: 'Renew soon', pill: 'pill pill-warn', connected: true }
        : account.healthReason === 'Disconnected.'
          ? { label: 'Disconnected', pill: 'pill', connected: false }
          : { label: 'Failed', pill: 'pill pill-danger', connected: false };

  return (
    <>
      <SectionTabs section="connections" />
      <section className="space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="page-title">Social accounts</h1>
            <p className="text-muted">
              Where your staff may post. You sign in at the network; we never see your password. Disconnect an account
              to stop it, and delete it once it is disconnected.
            </p>
          </div>
          <ViewToggle current={view} hrefs={hrefs} />
        </div>
        {error ? (
          <p className="rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}

        {choice?.ok ? (
          <div className="space-y-3 card p-6">
            <PickAccountsForm pending={pending!} accounts={choice.data.accounts} />
          </div>
        ) : pending ? (
          <p className="text-sm text-muted">That sign-in expired. Connect again below.</p>
        ) : null}

        <section aria-labelledby="mine-heading" className="space-y-3">
          <h2 id="mine-heading" className="font-semibold">
            Your connections{accounts.data.length ? ` · ${accounts.data.length}` : ''}
          </h2>
          {accounts.data.length === 0 ? (
            <div className="empty">
              <h3 className="font-medium">Nothing connected yet</h3>
              <p className="mx-auto mt-1 max-w-md text-sm text-muted">
                Connect an account below so your staff have somewhere to post.
              </p>
            </div>
          ) : (
            <ul className={listClass}>
              {accounts.data.map((account) => {
                const state = stateOf(account);
                const stat = statOf.get(account.id);
                return (
                  <li key={account.id} className={itemClass}>
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <NetworkIcon network={account.network} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{account.name}</p>
                        <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
                          {NETWORK_LABEL[account.network] ?? account.network}
                          <span className={state.pill}>{state.label}</span>
                        </p>
                      </div>
                    </div>
                    {account.health !== 'ok' && account.healthReason && account.healthReason !== 'Disconnected.' ? (
                      <p className={`text-sm ${account.health === 'degraded' ? 'text-amber' : 'text-danger'}`}>
                        {account.healthReason}
                      </p>
                    ) : null}
                    {stat ? (
                      <p className="flex items-center gap-3 text-xs text-muted">
                        <span>
                          {stat.followers.toLocaleString('en-GB')} followers · {stat.change >= 0 ? '+' : ''}
                          {stat.change.toLocaleString('en-GB')} in 30 days
                          {stat.reach !== null ? ` · seen ${stat.reach.toLocaleString('en-GB')} times` : ''}
                        </span>
                        <Sparkline
                          values={stat.series.map((point) => point.followers)}
                          label="Followers over the last 30 days"
                        />
                      </p>
                    ) : null}
                    {account.health !== 'broken' ? (
                      <details>
                        <summary className="cursor-pointer text-xs font-medium text-accent hover:underline">
                          {signatures?.[account.id] ? 'Edit sign-off' : 'Add a sign-off'}
                        </summary>
                        <div className="pt-3">
                          <SignatureForm accountId={account.id} current={signatures?.[account.id] ?? ''} />
                        </div>
                      </details>
                    ) : null}
                    <div
                      className={`flex flex-wrap items-center gap-2 ${grid ? 'mt-auto border-t border-line-soft pt-4' : ''}`}
                    >
                      {state.connected ? (
                        <>
                          {account.health === 'degraded' && !usesLogin.has(account.network) ? (
                            <form action={connectNetworkAction}>
                              <input type="hidden" name="network" value={account.network} />
                              <button type="submit" className="btn btn-sm btn-primary">
                                Renew
                              </button>
                            </form>
                          ) : null}
                          <ConfirmButton
                            action={disconnectAccountAction}
                            id={account.id}
                            message={`Disconnect ${account.name}? Posts waiting for it are cancelled. Its history is kept.`}
                            className="btn btn-sm"
                          >
                            Disconnect
                          </ConfirmButton>
                          <ConfirmButton
                            action={removeAccountAction}
                            id={account.id}
                            message=""
                            disabled
                            why="Disconnect it first, then you can delete it."
                            className="btn btn-sm"
                          >
                            Delete
                          </ConfirmButton>
                        </>
                      ) : (
                        <>
                          {usesLogin.has(account.network) ? (
                            <a href={`#connect-${account.network}`} className="btn btn-sm btn-primary">
                              Reconnect
                            </a>
                          ) : (
                            <form action={connectNetworkAction}>
                              <input type="hidden" name="network" value={account.network} />
                              <button type="submit" className="btn btn-sm btn-primary">
                                Reconnect
                              </button>
                            </form>
                          )}
                          <ConfirmButton
                            action={removeAccountAction}
                            id={account.id}
                            message={`Delete ${account.name} for good? Its post history is deleted too. This cannot be undone.`}
                            className="btn btn-sm btn-danger"
                          >
                            Delete
                          </ConfirmButton>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="add-heading" className="space-y-3">
          <h2 id="add-heading" className="font-semibold">
            Add a connection
          </h2>
          <ul className={listClass}>
            {(networks.ok ? networks.data : []).map((network) => (
              <li key={network.network} className={`${itemClass} ${network.configured ? '' : 'opacity-60'}`}>
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <NetworkIcon network={network.network} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{network.label}</p>
                    {network.configured ? null : <p className="text-sm text-muted">Not switched on yet</p>}
                  </div>
                </div>
                {network.configured && network.auth === 'credentials' ? (
                  <details
                    id={`connect-${network.network}`}
                    open={needsAttention.has(network.network)}
                    className="min-w-0 basis-full"
                  >
                    <summary className="btn btn-sm w-fit cursor-pointer list-none">Connect</summary>
                    <div className="pt-3">
                      <ConnectLoginForm network={network.network} fields={network.fields} />
                    </div>
                  </details>
                ) : network.configured ? (
                  <form action={connectNetworkAction}>
                    <input type="hidden" name="network" value={network.network} />
                    <button type="submit" className="btn btn-sm">
                      Connect
                    </button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </section>

        <details className="card p-5">
          <summary className="cursor-pointer font-medium">Facebook or Instagram not connecting?</summary>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-text-2">
            <li>On Meta&apos;s screen, tick your Page (and your Instagram account) before you continue.</li>
            <li>
              Sign in with a Facebook account that has full control of the Page, and is an admin, developer or tester of
              the Meta app.
            </li>
            <li>Instagram must be a business or creator account, linked to that Page.</li>
            <li>
              In the Meta app&apos;s login configuration, add pages_show_list, pages_manage_posts,
              pages_read_engagement, instagram_basic and instagram_content_publish. If the Page is in a business
              portfolio, add business_management too.
            </li>
            <li>
              The address Meta opens should contain <code>config_id</code>. If it does not, META_LOGIN_CONFIG_ID is
              missing on the server.
            </li>
          </ul>
        </details>

        <details className="space-y-3">
          <summary className="cursor-pointer font-medium">Advanced: accounts your staff may tag</summary>
          <p className="pt-3 text-sm text-muted">
            Your staff member never tags anyone it was not given. Save the accounts it may tag, per network. A post that
            tags any other account is stopped.
          </p>
          {mentions.ok && mentions.data.length ? (
            <ul className="card divide-y divide-line-soft">
              {mentions.data.map((mention) => (
                <li
                  key={`${mention.network}:${mention.handle}`}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm"
                >
                  <span>
                    <span className="font-medium">@{mention.handle}</span>
                    <span className="text-muted"> · {mention.network}</span>
                    {mention.name ? <span className="text-muted"> · {mention.name}</span> : null}
                    <span className={`ml-2 ${mention.verified ? 'pill pill-ok' : 'pill'}`}>
                      {mention.verified ? 'Confirmed by the network' : 'Your word'}
                    </span>
                  </span>
                  <form action={removeMentionAction}>
                    <input type="hidden" name="network" value={mention.network} />
                    <input type="hidden" name="handle" value={mention.handle} />
                    <button type="submit" className="text-danger hover:underline">
                      Remove
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          ) : null}
          <details className="card p-5">
            <summary className="cursor-pointer font-medium">Save an account</summary>
            <div className="pt-4">
              <MentionForm networks={networks.ok ? networks.data : []} />
            </div>
          </details>
        </details>
      </section>
    </>
  );
}
