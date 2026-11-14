"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import {
  GlassPanel,
  ActionButton,
  FilterSearch,
  FilterSelect,
  DataTable,
  MegaStat,
  ConfirmModal,
} from "@/components/admin/AdminUi";
import { AdminToolsPanel, UserToolAccessEditor } from "@/components/admin/AdminToolsPanel";
import { runGuardedUsersFetch } from "@/components/admin/user-management-request-guard";
import { isUsersListFiltered, resolveUsersSummaryTotal } from "@/components/admin/user-management-summary";
import { Modal } from "@/components/ui";
import type { ToolKey } from "@/lib/tool-access";
import type { ToolAccessMode, ToolAccessRow } from "@/lib/tool-user-access";
import { emptyToolAccessMap } from "@/lib/tool-user-access";
import { formatAdminUserDate } from "@/lib/admin-user-account-date";
import {
  ADMIN_ACCESS_LABELS,
  classifyAdminUserAccess,
  type AdminUserAccessLabel,
} from "@/lib/admin-user-access";

type UserRow = {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  imageUrl: string | null;
  tier: string;
  membershipKind: string | null;
  role: string;
  whopUserId: string | null;
  whopMembershipId: string | null;
  createdAt: number;
  lastSignInAt: number | null;
  banned: boolean;
  accessLabel: AdminUserAccessLabel;
  deskAccess: boolean;
  accessSummary: string;
};

type UserDetail = UserRow & {
  allEmails: string[];
  publicMetadata: Record<string, unknown>;
  lastActiveAt: number | null;
  phoneNumbers: string[];
  toolAccess: ToolAccessRow[];
};

type UsersResponse = {
  users: UserRow[];
  total: number;
  page: number;
  limit: number;
  pages: number;
  filterNote?: string | null;
  stats?: {
    total: number;
    premium: number;
    admins: number;
    community: number;
    free: number;
  } | null;
};

const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;

export function UserManagement() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [pageLimit, setPageLimit] = useState<number>(50);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [accessFilter, setAccessFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [selectedUser, setSelectedUser] = useState<UserDetail | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [banConfirm, setBanConfirm] = useState<UserRow | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<UserRow | null>(null);
  const [actionError, setActionError] = useState("");
  const [filterNote, setFilterNote] = useState<string | null>(null);
  const [globalStats, setGlobalStats] = useState<UsersResponse["stats"]>(null);
  const [section, setSection] = useState<"users" | "tools">("users");

  // Bumped once per fetchUsers() call so a response can tell whether a newer
  // request has superseded it before applying its data — see
  // user-management-request-guard.ts for why this exists (the un-debounced
  // search box can fire several overlapping requests, and without this an
  // earlier, slower response could resolve after a later one and overwrite
  // the screen with stale results).
  const latestUsersRequestIdRef = useRef(0);
  // Same race, different fetch: bumped once per openUserDetail() call so a slower detail
  // response for a row clicked EARLIER can't land after a faster one for a row clicked
  // LATER and overwrite the edit drawer with the wrong user. There is no per-row loading
  // state disabling the "Edit" button, so two rows clicked in quick succession (or the same
  // row double-clicked) genuinely fire two overlapping `GET /api/admin/users/:id` requests —
  // and `deleteConfirm`/`banConfirm` are seeded straight from `selectedUser`, so a stale
  // overwrite here risks an admin banning/deleting the wrong account while believing the
  // drawer reflects the row they most recently clicked. Deliberately a SEPARATE ref from
  // `latestUsersRequestIdRef` above — that one tracks the list fetch, this one the detail
  // fetch; conflating them would make an ordinary list refetch spuriously drop an in-flight
  // detail fetch (or vice versa).
  const latestUserDetailRequestIdRef = useRef(0);

  const fetchUsers = useCallback(async () => {
    const requestId = ++latestUsersRequestIdRef.current;
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), limit: String(pageLimit) });
    if (query) params.set("q", query);
    if (accessFilter) params.set("access", accessFilter);
    if (roleFilter) params.set("role", roleFilter);

    try {
      await runGuardedUsersFetch(
        requestId,
        () => latestUsersRequestIdRef.current,
        async () => {
          const res = await fetch(`/api/admin/users?${params}`);
          if (!res.ok) return null;
          return (await res.json()) as UsersResponse;
        },
        (data) => {
          if (!data) return;
          setUsers(data.users);
          setTotal(data.total);
          setPages(data.pages);
          setFilterNote(data.filterNote ?? null);
          setGlobalStats(data.stats ?? null);
        }
      );
    } finally {
      // Only the still-current request gets to clear the spinner — a
      // superseded request's `finally` must not flip `loading` back to
      // false while the request that replaced it is still in flight.
      if (latestUsersRequestIdRef.current === requestId) setLoading(false);
    }
  }, [page, pageLimit, query, accessFilter, roleFilter]);

  useEffect(() => { fetchUsers(); }, [fetchUsers]);

  const handleSearch = (v: string) => {
    setQuery(v);
    setPage(1);
  };

  const openUserDetail = async (userId: string) => {
    const requestId = ++latestUserDetailRequestIdRef.current;
    await runGuardedUsersFetch(
      requestId,
      () => latestUserDetailRequestIdRef.current,
      async () => {
        const res = await fetch(`/api/admin/users/${userId}`);
        if (!res.ok) return null;
        return (await res.json()) as UserDetail;
      },
      (data) => {
        if (!data) return;
        setSelectedUser(data);
        setEditOpen(true);
      }
    );
  };

  const syncWhop = async (email: string) => {
    setSyncing(email);
    setActionError("");
    try {
      const res = await fetch("/api/admin/users/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setActionError(data.error ?? "Billing sync failed");
        return;
      }
      await fetchUsers();
      if (selectedUser?.email === email) {
        const detail = await fetch(`/api/admin/users/${selectedUser.id}`);
        if (detail.ok) setSelectedUser(await detail.json());
      }
    } finally {
      setSyncing(null);
    }
  };

  const handleBan = async () => {
    if (!banConfirm) return;
    setActionError("");
    const res = await fetch(`/api/admin/users/${banConfirm.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ banned: !banConfirm.banned }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setActionError(data.error ?? "Ban action failed");
      return;
    }
    setBanConfirm(null);
    fetchUsers();
  };

  const handleDelete = async () => {
    if (!deleteConfirm) return;
    setActionError("");
    const res = await fetch(`/api/admin/users/${deleteConfirm.id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setActionError(data.error ?? "Delete failed");
      return;
    }
    setDeleteConfirm(null);
    setEditOpen(false);
    setSelectedUser(null);
    fetchUsers();
  };

  const premiumCount = globalStats?.premium ?? users.filter((u) => u.accessLabel === "premium").length;
  const adminCount = globalStats?.admins ?? users.filter((u) => u.accessLabel === "admin").length;
  const freeCount = globalStats?.free ?? users.filter((u) => u.accessLabel === "free").length;
  const communityCount = globalStats?.community ?? users.filter((u) => u.accessLabel === "community").length;
  // See user-management-summary.ts for why `query` must gate this the same way the Access/Role
  // dropdowns already do — omitting it produced a self-contradictory pagination footer.
  const isFiltered = isUsersListFiltered({ accessFilter, roleFilter, query });
  const totalUsers = resolveUsersSummaryTotal({
    isFiltered,
    queryScopedTotal: total,
    globalTotal: globalStats?.total,
  });
  const showingFrom = users.length === 0 ? 0 : (page - 1) * pageLimit + 1;
  const showingTo = users.length === 0 ? 0 : showingFrom + users.length - 1;

  return (
    <div className="admin-v2-users space-y-6">
      <nav className="admin-v2-users-nav" aria-label="User management sections">
        <button
          type="button"
          className={clsx("admin-v2-users-nav-btn", section === "users" && "admin-v2-users-nav-btn-active")}
          onClick={() => setSection("users")}
        >
          Users
        </button>
        <button
          type="button"
          className={clsx("admin-v2-users-nav-btn", section === "tools" && "admin-v2-users-nav-btn-active")}
          onClick={() => setSection("tools")}
        >
          Tools &amp; access
        </button>
      </nav>

      {section === "tools" ? (
        <AdminToolsPanel />
      ) : (
        <>
      {/* Stats bar */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <MegaStat
          label={isFiltered ? "Matching" : "Total users"}
          value={String(totalUsers)}
          tone="cyan"
        />
        <MegaStat label="Premium" value={String(premiumCount)} tone="bull" />
        <MegaStat label="Free signup" value={String(freeCount)} tone="neutral" />
        <MegaStat label="Community" value={String(communityCount)} tone="neutral" />
        <MegaStat label="Admins" value={String(adminCount)} tone="violet" />
      </div>

      {/* Filters */}
      <GlassPanel accent="cyan">
        <div className="flex flex-wrap gap-3 items-end">
          <FilterSearch
            label="Search"
            value={query}
            onChange={handleSearch}
            placeholder="Email, name, or user ID…"
          />
          <FilterSelect
            label="Access type"
            value={accessFilter}
            onChange={(v) => { setAccessFilter(v); setPage(1); }}
            options={[
              { value: "", label: "All access types" },
              { value: "premium", label: "Premium (full desk)" },
              { value: "free", label: "Free (marketing only)" },
              { value: "community", label: "Community (SPX Slayer)" },
              { value: "admin", label: "Admins" },
            ]}
          />
          <FilterSelect
            label="Clerk role"
            value={roleFilter}
            onChange={(v) => { setRoleFilter(v); setPage(1); }}
            options={[
              { value: "", label: "Any role" },
              { value: "admin", label: "role=admin" },
              { value: "member", label: "Members" },
            ]}
          />
          <FilterSelect
            label="Rows"
            value={String(pageLimit)}
            onChange={(v) => {
              setPageLimit(Number(v) || 50);
              setPage(1);
            }}
            options={PAGE_SIZE_OPTIONS.map((n) => ({
              value: String(n),
              label: `${n} / page`,
            }))}
          />
          <ActionButton variant="primary" onClick={() => setCreateOpen(true)}>
            + Create user
          </ActionButton>
          <Link
            href="/admin?tab=ops&auditAction=admin_user"
            className="text-[10px] font-mono text-white/30 hover:text-cyan-400/80 uppercase tracking-wider"
          >
            User audit log →
          </Link>
        </div>
        {filterNote && (
          <p className="text-[10px] text-amber-200/60 font-mono mt-3">{filterNote}</p>
        )}
        {actionError && (
          <p className="text-[11px] text-red-400 font-mono mt-2">{actionError}</p>
        )}
      </GlassPanel>

      {/* User table */}
      <GlassPanel accent="cyan" title="Users">
        {loading ? (
          <p className="admin-api-muted p-4">Loading users…</p>
        ) : users.length === 0 ? (
          <p className="admin-api-muted p-4">No users found.</p>
        ) : (
          <div className="admin-users-table-wrap max-h-[min(72vh,960px)] overflow-y-auto">
          <DataTable>
            <thead>
              <tr>
                <th className="admin-th">User</th>
                <th className="admin-th">Access</th>
                <th className="admin-th">Desk</th>
                <th className="admin-th">Billing</th>
                <th className="admin-th">Joined</th>
                <th className="admin-th">Last seen</th>
                <th className="admin-th">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id} className="admin-tr">
                  <td className="admin-td">
                    <div className="flex items-center gap-2">
                      {user.imageUrl && (
                        <img
                          src={user.imageUrl}
                          alt=""
                          className="size-6 rounded-full"
                        />
                      )}
                      <div>
                        <p className="text-xs text-white/90 font-mono">
                          {user.firstName} {user.lastName}
                        </p>
                        <p className="text-[10px] text-white/40 font-mono truncate max-w-[180px]">
                          {user.email ?? user.id}
                        </p>
                        {user.banned && (
                          <span className="text-[9px] font-mono uppercase text-red-400/90">banned</span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="admin-td">
                    <AccessBadge
                      label={user.accessLabel ?? classifyAccessFallback(user)}
                      summary={user.accessSummary}
                    />
                  </td>
                  <td className="admin-td">
                    <DeskAccessBadge allowed={user.deskAccess ?? false} />
                  </td>
                  <td className="admin-td">
                    <span className={clsx(
                      "text-[10px] font-mono",
                      user.whopMembershipId ? "text-bull/70" : "text-white/20"
                    )}>
                      {user.whopMembershipId ? "linked" : "—"}
                    </span>
                  </td>
                  <td className="admin-td">
                    <span className="text-[10px] text-white/40 font-mono">
                      {formatDate(user.createdAt)}
                    </span>
                  </td>
                  <td className="admin-td">
                    <span className="text-[10px] text-white/40 font-mono">
                      {user.lastSignInAt ? formatDate(user.lastSignInAt) : "never"}
                    </span>
                  </td>
                  <td className="admin-td">
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => openUserDetail(user.id)}
                        className="admin-action-btn text-[10px] px-2 py-0.5"
                      >
                        Edit
                      </button>
                      {user.email && (
                        <button
                          type="button"
                          onClick={() => syncWhop(user.email!)}
                          disabled={syncing === user.email}
                          className="admin-action-btn text-[10px] px-2 py-0.5"
                        >
                          {syncing === user.email ? "…" : "Sync"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setBanConfirm(user)}
                        className={clsx(
                          "admin-action-btn admin-action-btn-danger text-[10px] px-2 py-0.5",
                          user.banned && "opacity-60"
                        )}
                      >
                        {user.banned ? "Unban" : "Ban"}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          </div>
        )}

        {/* Pagination */}
        <div className="flex items-center justify-between px-4 py-3 border-t border-white/5 gap-3 flex-wrap">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1}
            className="admin-action-btn text-[10px]"
          >
            ← Prev
          </button>
          <span className="text-[10px] text-white/40 font-mono text-center">
            {isFiltered ? (
              <>Showing {showingFrom}–{showingTo} of {total} matching</>
            ) : (
              <>Showing {showingFrom}–{showingTo} of {totalUsers} users</>
            )}
            {pages > 1 ? ` · page ${page} of ${pages}` : ""}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(pages, p + 1))}
            disabled={pages <= 1 || page >= pages}
            className="admin-action-btn text-[10px]"
          >
            Next →
          </button>
        </div>
      </GlassPanel>

      {/* Edit user modal */}
      {selectedUser && (
        <EditUserModal
          user={selectedUser}
          open={editOpen}
          onClose={() => { setEditOpen(false); setSelectedUser(null); }}
          onSaved={() => { fetchUsers(); setEditOpen(false); setSelectedUser(null); }}
          onSync={() => selectedUser.email ? syncWhop(selectedUser.email) : undefined}
          onDelete={() => setDeleteConfirm(selectedUser)}
          syncing={syncing === selectedUser.email}
        />
      )}

      {/* Delete confirm */}
      <ConfirmModal
        open={!!deleteConfirm}
        title="Delete user permanently?"
        body={`This removes ${deleteConfirm?.email ?? deleteConfirm?.id} from auth and deletes their Postgres rows. This cannot be undone.`}
        confirmLabel="Delete"
        onConfirm={handleDelete}
        onCancel={() => setDeleteConfirm(null)}
      />

      {/* Create user modal */}
      <CreateUserModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => { setCreateOpen(false); fetchUsers(); }}
      />

      {/* Ban confirm */}
      <ConfirmModal
        open={!!banConfirm}
        title={banConfirm?.banned ? "Unban user?" : "Ban user?"}
        body={
          banConfirm?.banned
            ? `This will restore access for ${banConfirm.email ?? banConfirm.id}.`
            : `This will immediately block ${banConfirm?.email ?? banConfirm?.id} from signing in.`
        }
        confirmLabel={banConfirm?.banned ? "Unban" : "Ban"}
        onConfirm={handleBan}
        onCancel={() => setBanConfirm(null)}
      />
        </>
      )}
    </div>
  );
}

function EditUserModal({
  user,
  open,
  onClose,
  onSaved,
  onSync,
  onDelete,
  syncing,
}: {
  user: UserDetail;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  onSync: () => void;
  onDelete: () => void;
  syncing: boolean;
}) {
  const [firstName, setFirstName] = useState(user.firstName ?? "");
  const [lastName, setLastName] = useState(user.lastName ?? "");
  const [tier, setTier] = useState(user.tier);
  const [role, setRole] = useState(user.role);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [signInUrl, setSignInUrl] = useState<string | null>(null);
  const [linkLoading, setLinkLoading] = useState(false);
  const [toolAccess, setToolAccess] = useState<Record<ToolKey, ToolAccessMode>>(() =>
    emptyToolAccessMap()
  );

  useEffect(() => {
    setFirstName(user.firstName ?? "");
    setLastName(user.lastName ?? "");
    setTier(user.tier);
    setRole(user.role);
    setError("");
    const modes = emptyToolAccessMap();
    for (const row of user.toolAccess ?? []) {
      modes[row.key] = row.mode;
    }
    setToolAccess(modes);
  }, [user]);

  const mintSignInLink = async () => {
    setLinkLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/users/${user.id}/sign-in-link`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not create sign-in link");
        return;
      }
      setSignInUrl(data.url);
    } finally {
      setLinkLoading(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firstName, lastName, tier, role, toolAccess }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error ?? "Save failed");
        return;
      }
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} size="lg" className="admin-confirm-modal">
      <p className="admin-confirm-kicker">User detail</p>
      <h3 className="admin-confirm-title">
        {user.firstName} {user.lastName}
      </h3>
      <p className="text-xs text-white/40 font-mono mb-4">{user.id}</p>

      <div className="flex flex-wrap items-center gap-2 mb-4 p-3 rounded border border-white/10 bg-white/[0.02]">
        <AccessBadge
          label={user.accessLabel ?? classifyAccessFallback(user)}
          summary={user.accessSummary}
        />
        <DeskAccessBadge allowed={user.deskAccess ?? false} />
        {user.accessSummary && (
          <p className="text-[10px] text-white/45 font-mono w-full sm:w-auto sm:flex-1 min-w-[12rem]">
            {user.accessSummary}
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
        <div>
          <label className="admin-filter-label block mb-1" htmlFor="edit-user-first-name">First name</label>
          <input
            id="edit-user-first-name"
            className="admin-filter-input w-full"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
        </div>
        <div>
          <label className="admin-filter-label block mb-1" htmlFor="edit-user-last-name">Last name</label>
          <input
            id="edit-user-last-name"
            className="admin-filter-input w-full"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
          />
        </div>
        <div>
          <label className="admin-filter-label block mb-1" htmlFor="edit-user-tier">Tier</label>
          <select
            id="edit-user-tier"
            className="admin-filter-select w-full"
            value={tier}
            onChange={(e) => setTier(e.target.value)}
          >
            <option value="free">free</option>
            <option value="community">community</option>
            <option value="premium">premium</option>
          </select>
        </div>
        <div>
          <label className="admin-filter-label block mb-1" htmlFor="edit-user-role">Role</label>
          <select
            id="edit-user-role"
            className="admin-filter-select w-full"
            value={role}
            onChange={(e) => setRole(e.target.value)}
          >
            <option value="">member</option>
            <option value="admin">admin</option>
          </select>
        </div>
      </div>

      <div className="border-t border-white/5 pt-4 mb-4">
        <p className="admin-filter-label mb-2">Tool access overrides</p>
        <UserToolAccessEditor
          rows={user.toolAccess ?? []}
          value={toolAccess}
          onChange={setToolAccess}
        />
      </div>

      {/* Info section */}
      <div className="border-t border-white/5 pt-3 mb-4">
        <div className="grid grid-cols-2 gap-2 text-[10px] font-mono text-white/50">
          <div>
            <span className="text-white/30">Emails: </span>
            {user.allEmails?.join(", ") ?? "—"}
          </div>
          <div>
            <span className="text-white/30">Phone: </span>
            {user.phoneNumbers?.join(", ") ?? "—"}
          </div>
          <div>
            <span className="text-white/30">Billing kind: </span>
            {user.membershipKind ?? "—"}
          </div>
          <div>
            <span className="text-white/30">Billing user: </span>
            {user.whopUserId ?? "—"}
          </div>
          <div>
            <span className="text-white/30">Membership: </span>
            {user.whopMembershipId ?? "—"}
          </div>
          <div>
            <span className="text-white/30">Created: </span>
            {formatDate(user.createdAt)}
          </div>
          <div>
            <span className="text-white/30">Last sign-in: </span>
            {user.lastSignInAt ? formatDate(user.lastSignInAt) : "never"}
          </div>
          <div>
            <span className="text-white/30">Last active: </span>
            {user.lastActiveAt ? formatDate(user.lastActiveAt) : "—"}
          </div>
          <div>
            <span className="text-white/30">Banned: </span>
            {user.banned ? "YES" : "no"}
          </div>
        </div>
      </div>

      {/* Metadata */}
      <details className="mb-4">
        <summary className="text-[10px] text-white/30 font-mono cursor-pointer">
          Raw publicMetadata
        </summary>
        <pre className="admin-json-block text-[10px] mt-1 max-h-32 overflow-auto">
          {JSON.stringify(user.publicMetadata, null, 2)}
        </pre>
      </details>

      {signInUrl && (
        <div className="mb-4 p-2 rounded border border-cyan-500/20 bg-cyan-500/5">
          <p className="text-[10px] text-white/40 font-mono mb-1">One-time sign-in link (15 min):</p>
          <input
            className="admin-filter-input w-full text-[10px]"
            aria-label="One-time sign-in link"
            readOnly
            value={signInUrl}
            onFocus={(e) => e.target.select()}
          />
        </div>
      )}

      {error && (
        <p className="text-[11px] text-red-400 font-mono mb-2">{error}</p>
      )}

      <div className="admin-confirm-actions flex-wrap">
        <ActionButton onClick={onClose}>Cancel</ActionButton>
        <ActionButton onClick={onDelete} variant="danger">
          Delete
        </ActionButton>
        <ActionButton onClick={mintSignInLink} disabled={linkLoading}>
          {linkLoading ? "…" : "Sign-in link"}
        </ActionButton>
        <ActionButton onClick={onSync} disabled={syncing || !user.email}>
          {syncing ? "Syncing…" : "Sync billing"}
        </ActionButton>
        <ActionButton onClick={save} disabled={saving} variant="primary">
          {saving ? "Saving…" : "Save changes"}
        </ActionButton>
      </div>
    </Modal>
  );
}

function CreateUserModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [tier, setTier] = useState("free");
  const [role, setRole] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/admin/users/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, phone, firstName, lastName, tier, role }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error ?? "Create failed");
        return;
      }
      setEmail("");
      setPhone("");
      setFirstName("");
      setLastName("");
      setTier("free");
      setRole("");
      onCreated();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} size="md" className="admin-confirm-modal">
      <p className="admin-confirm-kicker">New user</p>
      <h3 className="admin-confirm-title">Create user manually</h3>
      <p className="text-[10px] text-white/30 font-mono mb-4">
        Manual account creation requires email and phone. Billing sync runs automatically after create.
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
        <div className="sm:col-span-2">
          <label className="admin-filter-label block mb-1" htmlFor="create-user-email">Email *</label>
          <input
            id="create-user-email"
            className="admin-filter-input w-full"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="user@example.com"
          />
        </div>
        <div className="sm:col-span-2">
          <label className="admin-filter-label block mb-1" htmlFor="create-user-phone">Phone *</label>
          <input
            id="create-user-phone"
            className="admin-filter-input w-full"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+1234567890"
          />
        </div>
        <div>
          <label className="admin-filter-label block mb-1" htmlFor="create-user-first-name">First name</label>
          <input
            id="create-user-first-name"
            className="admin-filter-input w-full"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
        </div>
        <div>
          <label className="admin-filter-label block mb-1" htmlFor="create-user-last-name">Last name</label>
          <input
            id="create-user-last-name"
            className="admin-filter-input w-full"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
          />
        </div>
        <div>
          <label className="admin-filter-label block mb-1" htmlFor="create-user-tier">Tier</label>
          <select
            id="create-user-tier"
            className="admin-filter-select w-full"
            value={tier}
            onChange={(e) => setTier(e.target.value)}
          >
            <option value="free">free</option>
            <option value="community">community</option>
            <option value="premium">premium</option>
          </select>
        </div>
        <div>
          <label className="admin-filter-label block mb-1" htmlFor="create-user-role">Role</label>
          <select
            id="create-user-role"
            className="admin-filter-select w-full"
            value={role}
            onChange={(e) => setRole(e.target.value)}
          >
            <option value="">member</option>
            <option value="admin">admin</option>
          </select>
        </div>
      </div>

      {error && (
        <p className="text-[11px] text-red-400 font-mono mb-2">{error}</p>
      )}

      <div className="admin-confirm-actions">
        <ActionButton onClick={onClose}>Cancel</ActionButton>
        <ActionButton onClick={submit} disabled={saving || !email || !phone} variant="primary">
          {saving ? "Creating…" : "Create user"}
        </ActionButton>
      </div>
    </Modal>
  );
}

function classifyAccessFallback(user: Pick<UserRow, "tier" | "membershipKind" | "role">): AdminUserAccessLabel {
  return classifyAdminUserAccess({
    tier: user.tier,
    membershipKind: user.membershipKind,
    role: user.role,
  }).accessLabel;
}

function AccessBadge({ label, summary }: { label: AdminUserAccessLabel; summary?: string }) {
  const copy = ADMIN_ACCESS_LABELS[label];
  return (
    <span
      className={clsx(
        "inline-block px-1.5 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider border",
        label === "admin" && "bg-violet-500/15 text-violet-300 border-violet-500/20",
        label === "premium" && "bg-bull/15 text-bull border-bull/20",
        label === "community" && "bg-sky-500/15 text-sky-300 border-sky-500/20",
        label === "free" && "bg-white/5 text-white/40 border-white/10"
      )}
      title={summary ?? copy.title}
    >
      {copy.short}
    </span>
  );
}

function DeskAccessBadge({ allowed }: { allowed: boolean }) {
  return (
    <span
      className={clsx(
        "inline-block px-1.5 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider border",
        allowed
          ? "bg-emerald-500/10 text-emerald-300/90 border-emerald-500/20"
          : "bg-white/5 text-white/30 border-white/10"
      )}
      title={allowed ? "Can open /dashboard and premium desk routes" : "Marketing site and /upgrade only"}
    >
      {allowed ? "Desk" : "No desk"}
    </span>
  );
}

// Account-date formatting (ET-anchored) lives in a pure sibling module — see
// `admin-user-account-date.ts`'s own header for why it's split out and the bug it fixes.
const formatDate = formatAdminUserDate;
