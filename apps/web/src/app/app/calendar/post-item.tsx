import Link from 'next/link';
import { cancelPostAction, resolvePostAction, setPostTagAction } from '@/app/actions/social';
import { NetworkIcon } from '@/components/app/network-icon';
import { type Tag, TagPill } from '@/components/app/tag';
import { NETWORK_LABEL } from '@/lib/staff';
import { localTime } from '@/lib/zoned';
import { PostEditForm } from './post-edit-form';

export interface Post {
  id: string;
  body: string;
  state: 'scheduled' | 'published' | 'failed' | 'cancelled';
  scheduledFor: string;
  permalink: string | null;
  /** Set when a person wrote the post by hand. */
  createdBy: string | null;
  accountId: string;
  updatedAt: string;
  followUps: string[];
  followUpsSent: number;
  followUpError: string | null;
  tag: Tag | null;
  account: { name: string; network: string; health: string } | null;
  publish: { state: string; error: string | null } | null;
}

const STATE: Record<Post['state'], string> = {
  scheduled: 'Scheduled',
  published: 'Published',
  failed: 'Needs you',
  cancelled: 'Cancelled',
};

const PILL: Record<Post['state'], string> = {
  scheduled: 'pill pill-accent',
  published: 'pill pill-ok',
  failed: 'pill pill-danger',
  cancelled: 'pill',
};

/** What the person should see: a post the network is still working on, or one we are unsure about, is not just "Scheduled". */
function label(post: Post): string {
  if (post.state === 'scheduled' && post.publish?.state === 'processing') return 'Processing at the network';
  if (post.state === 'scheduled' && post.publish?.state === 'uncertain') return 'Checking whether it went up';
  return STATE[post.state];
}

/** A post that has not been sent and can still be changed. */
const isEditable = (post: Post) => post.state === 'scheduled' && (!post.publish || post.publish.state === 'pending');

/** One scheduled, published or failed post, with what a person can do to it. The same in the grid and the list. */
export function PostItem({ post, allTags, timeZone }: { post: Post; allTags: Tag[]; timeZone: string }) {
  return (
    <>
      <div className="flex items-center gap-3">
        <NetworkIcon network={post.account?.network ?? ''} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{post.account?.name ?? 'Account removed'}</p>
          <p className="text-xs text-muted">
            {NETWORK_LABEL[post.account?.network ?? ''] ?? post.account?.network} ·{' '}
            {localTime(post.scheduledFor, timeZone)}
          </p>
        </div>
        <span className={PILL[post.state]}>{label(post)}</span>
      </div>
      {post.tag || post.createdBy ? (
        <div className="flex flex-wrap items-center gap-2">
          {post.tag ? <TagPill tag={post.tag} /> : null}
          {post.createdBy ? <span className="pill">Written by you</span> : null}
        </div>
      ) : null}
      <p className="line-clamp-4 text-sm whitespace-pre-wrap text-text-2">{post.body}</p>
      {post.followUps.length && post.state === 'published' ? (
        <p className="text-xs text-muted">
          Thread: {post.followUpsSent + 1} of {post.followUps.length + 1} posted
        </p>
      ) : null}
      {post.followUpError ? (
        <p className="text-xs text-danger">
          {post.followUpError}{' '}
          <Link href={`/app/compose?rest=${post.id}`} className="font-medium underline">
            Post the rest as a new thread
          </Link>
        </p>
      ) : null}
      {post.publish?.error && post.state !== 'published' ? (
        <p className="text-xs text-danger">{post.publish.error}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        {allTags.length ? (
          <form action={setPostTagAction} className="flex items-center gap-2">
            <input type="hidden" name="id" value={post.id} />
            <label className="sr-only" htmlFor={`tag-${post.id}`}>
              Tag for this post
            </label>
            <select
              id={`tag-${post.id}`}
              name="tagId"
              defaultValue={post.tag?.id ?? ''}
              className="field w-auto py-1 text-xs"
            >
              <option value="">No tag</option>
              {allTags.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            <button type="submit" className="text-xs font-medium text-accent hover:underline">
              Set tag
            </button>
          </form>
        ) : null}
        {post.permalink ? (
          <a href={post.permalink} className="text-accent hover:underline" rel="noreferrer" target="_blank">
            View post
          </a>
        ) : null}
        {post.state === 'scheduled' && (!post.publish || post.publish.state === 'pending') ? (
          <form action={cancelPostAction}>
            <input type="hidden" name="id" value={post.id} />
            <button type="submit" className="text-danger hover:underline">
              Cancel
            </button>
          </form>
        ) : null}
        {post.state === 'failed' ? (
          <>
            <form action={resolvePostAction}>
              <input type="hidden" name="id" value={post.id} />
              <input type="hidden" name="outcome" value="retry" />
              <button type="submit" className="font-medium text-accent hover:underline">
                Post it again
              </button>
            </form>
            <form action={resolvePostAction}>
              <input type="hidden" name="id" value={post.id} />
              <input type="hidden" name="outcome" value="published" />
              <button type="submit" className="hover:underline">
                It is already up
              </button>
            </form>
          </>
        ) : null}
      </div>
      {isEditable(post) ? (
        <details>
          <summary className="cursor-pointer text-xs font-medium text-accent hover:underline">
            Edit words or time
          </summary>
          <div className="pt-3">
            <PostEditForm id={post.id} body={post.body} updatedAt={post.updatedAt} />
          </div>
        </details>
      ) : null}
    </>
  );
}
