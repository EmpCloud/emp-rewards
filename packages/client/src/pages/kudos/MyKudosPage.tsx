import { useState, useEffect, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { Heart, ThumbsUp, Award, MessageSquare, Loader2, Edit, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { apiGet, apiPost, apiDelete, apiPut } from "@/api/client";
import { getUser } from "@/lib/auth-store";
import { cn, formatDate, getInitials } from "@/lib/utils";
import { tr, rewardsError } from "@/lib/i18n";

interface KudosItem {
  id: string;
  sender_id: number;
  receiver_id: number;
  message: string;
  points: number;
  visibility: string;
  is_anonymous: boolean;
  created_at: string;
  sender_name?: string;
  receiver_name?: string;
  category_name?: string;
  category_color?: string;
}

interface Reaction {
  id: string;
  kudos_id: string;
  user_id: number;
  reaction_type: string;
}

const REACTION_ICONS: Record<string, { icon: typeof Heart; label: string }> = {
  like: { icon: ThumbsUp, label: "Like" },
  clap: { icon: Award, label: "Clap" },
  heart: { icon: Heart, label: "Heart" },
};

type Tab = "received" | "sent";

export function MyKudosPage() {
  const user = getUser();
  // #16 — Honour ?tab=sent / ?tab=received deep-links from the dashboard
  // cards so they open the matching tab directly instead of always
  // landing on "received".
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab: Tab = searchParams.get("tab") === "sent" ? "sent" : "received";
  const [tab, setTab] = useState<Tab>(initialTab);

  // Keep the URL in sync so the back button + bookmarks behave correctly.
  useEffect(() => {
    if ((searchParams.get("tab") === "sent" ? "sent" : "received") !== tab) {
      setSearchParams({ tab }, { replace: true });
    }
  }, [tab, searchParams, setSearchParams]);

  const [kudosList, setKudosList] = useState<KudosItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [reactionsMap, setReactionsMap] = useState<Record<string, Reaction[]>>({});
  const [editingKudos, setEditingKudos] = useState<KudosItem | null>(null);
  const [editMessage, setEditMessage] = useState("");
  const [editLoading, setEditLoading] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [deletingKudos, setDeletingKudos] = useState<KudosItem | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const deleteKudos = async () => {
    if (!deletingKudos || deleteLoading) return;
    setDeleteLoading(true);
    setDeleteError(null);
    try {
      await apiDelete(`/kudos/${deletingKudos.id}`);
      setDeletingKudos(null);
      await fetchKudos(tab, page);
    } catch (err: any) {
      setDeleteError(rewardsError(err, "Failed to delete kudos"));
    } finally {
      setDeleteLoading(false);
    }
  };

  const saveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingKudos || editLoading || !editMessage.trim()) return;
    setEditLoading(true);
    setEditError(null);
    try {
      const message = editMessage.trim();
      await apiPut(`/kudos/${editingKudos.id}`, { message });
      setKudosList((items) => items.map((item) => item.id === editingKudos.id ? { ...item, message } : item));
      setEditingKudos(null);
    } catch (err: any) {
      setEditError(rewardsError(err, "Failed to edit kudos"));
    } finally {
      setEditLoading(false);
    }
  };

  const fetchKudos = useCallback(async (t: Tab, p: number) => {
    setLoading(true);
    try {
      // Fetch all kudos and filter client-side by sender/receiver
      // In production, the API would support filtering by sender_id/receiver_id
      const res = await apiGet<any>("/kudos", { page: p, perPage: 50 });
      if (res.success && res.data) {
        const allKudos: (KudosItem & { reactions?: Reaction[] })[] = res.data.data || [];
        const userId = user?.empcloudUserId;
        const filtered = allKudos.filter((k) =>
          t === "received" ? k.receiver_id === userId : k.sender_id === userId,
        );
        setKudosList(filtered);
        setTotalPages(res.data.totalPages || 1);
        // #18 — The /kudos endpoint now includes reactions per kudos so the
        // counts render on first paint instead of staying at 0 until the
        // user clicks a reaction button (which is what triggered the
        // lazy fetch in the old code).
        const seedMap: Record<string, Reaction[]> = {};
        for (const k of filtered) {
          if (k.reactions) seedMap[k.id] = k.reactions;
        }
        setReactionsMap(seedMap);
      }
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, [user?.empcloudUserId]);

  useEffect(() => {
    setPage(1);
    fetchKudos(tab, 1);
  }, [tab, fetchKudos]);

  useEffect(() => {
    fetchKudos(tab, page);
  }, [page, tab, fetchKudos]);

  const fetchReactions = async (kudosId: string) => {
    try {
      const res = await apiGet<any>(`/kudos/${kudosId}`);
      if (res.success && res.data) {
        setReactionsMap((prev) => ({ ...prev, [kudosId]: res.data.reactions || [] }));
      }
    } catch {
      // silent
    }
  };

  const handleReaction = async (kudosId: string, reactionType: string) => {
    if (!reactionsMap[kudosId]) {
      await fetchReactions(kudosId);
    }

    const reactions = reactionsMap[kudosId] || [];
    const existing = reactions.find(
      (r) => r.user_id === user?.empcloudUserId && r.reaction_type === reactionType,
    );

    try {
      if (existing) {
        await apiDelete(`/kudos/${kudosId}/reactions/${reactionType}`);
      } else {
        await apiPost(`/kudos/${kudosId}/reactions`, { reaction_type: reactionType });
      }
      await fetchReactions(kudosId);
    } catch {
      // silent
    }
  };

  const getReactionCounts = (kudosId: string) => {
    const reactions = reactionsMap[kudosId] || [];
    const counts: Record<string, number> = {};
    const userReacted: Record<string, boolean> = {};
    for (const r of reactions) {
      counts[r.reaction_type] = (counts[r.reaction_type] || 0) + 1;
      if (r.user_id === user?.empcloudUserId) {
        userReacted[r.reaction_type] = true;
      }
    }
    return { counts, userReacted };
  };

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={!!deletingKudos}
        title={tr("Delete kudos?")}
        error={deleteError}
        message={tr("This permanently deletes your kudos and reverses its credited points and sender bonus. Already-spent points may leave a negative balance. This cannot be undone.")}
        confirmLabel={tr("Delete")}
        cancelLabel={tr("Cancel")}
        tone="danger"
        loading={deleteLoading}
        onConfirm={deleteKudos}
        onCancel={() => { if (!deleteLoading) setDeletingKudos(null); }}
      />
      {editingKudos && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={saveEdit} role="dialog" aria-modal="true" aria-labelledby="edit-kudos-title" className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl">
            <h2 id="edit-kudos-title" className="text-lg font-semibold">{tr("Edit kudos")}</h2>
            <label htmlFor="edit-kudos-message" className="mt-4 block text-sm font-medium">{tr("Message")}</label>
            <textarea id="edit-kudos-message" autoFocus required maxLength={1000} rows={5} value={editMessage} disabled={editLoading} onChange={(e) => setEditMessage(e.target.value)} className="mt-2 w-full rounded-lg border border-gray-300 p-3" />
            {editError && <p role="alert" className="mt-2 text-sm text-red-600">{editError}</p>}
            <div className="mt-4 flex justify-end gap-3">
              <button type="button" disabled={editLoading} onClick={() => setEditingKudos(null)} className="rounded-lg border px-4 py-2">{tr("Cancel")}</button>
              <button type="submit" disabled={editLoading || !editMessage.trim()} className="rounded-lg bg-amber-600 px-4 py-2 text-white disabled:opacity-50">{editLoading ? tr("Saving...") : tr("Save changes")}</button>
            </div>
          </form>
        </div>
      )}
      <div>
        <h1 className="text-2xl font-bold text-gray-900">{tr("My Kudos")}</h1>
        <p className="mt-1 text-sm text-gray-500">{tr("View kudos you have sent and received.")}</p>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-gray-200">
        <button
          onClick={() => setTab("received")}
          className={cn(
            "px-4 py-2.5 text-sm font-medium border-b-2 transition-colors",
            tab === "received"
              ? "border-amber-500 text-amber-600"
              : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300",
          )}
        >

          {tr("Received")}
        </button>
        <button
          onClick={() => setTab("sent")}
          className={cn(
            "px-4 py-2.5 text-sm font-medium border-b-2 transition-colors",
            tab === "sent"
              ? "border-amber-500 text-amber-600"
              : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300",
          )}
        >

          {tr("Sent")}
        </button>
      </div>

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
        </div>
      ) : kudosList.length === 0 ? (
        <div className="rounded-lg border border-gray-200 bg-white p-12 text-center">
          <Heart className="mx-auto h-12 w-12 text-gray-300" />
          <p className="mt-3 text-sm text-gray-500">
            {tab === "received"
              ? tr("No kudos received yet.")
              : tr("No kudos sent yet. Go send some recognition!")}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {kudosList.map((kudos) => {
            const { counts, userReacted } = getReactionCounts(kudos.id);
            return (
              <div
                key={kudos.id}
                className="rounded-lg border border-gray-200 bg-white p-6 transition-shadow hover:shadow-sm"
              >
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 text-amber-700 text-sm font-semibold">
                      {tab === "received"
                        ? kudos.is_anonymous
                          ? "?"
                          : getInitials(kudos.sender_name || `User ${kudos.sender_id}`)
                        : getInitials(kudos.receiver_name || `User ${kudos.receiver_id}`)}
                    </div>
                    <div>
                      <p className="text-sm font-medium text-gray-900">
                        {tab === "received" ? (
                          <>
                            <span className="font-semibold">
                              {kudos.is_anonymous ? tr("Anonymous") : kudos.sender_name || tr("User #{{id}}", { id: kudos.sender_id })}
                            </span>
                            <span className="text-gray-500">  {tr("sent you kudos")}</span>
                          </>
                        ) : (
                          <>
                            <span className="text-gray-500">{tr("You recognized")} </span>
                            <span className="font-semibold">
                              {kudos.receiver_name || tr("User #{{id}}", { id: kudos.receiver_id })}
                            </span>
                          </>
                        )}
                      </p>
                      <p className="text-xs text-gray-400">{formatDate(kudos.created_at)}</p>
                    </div>
                  </div>
                  {kudos.points > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700">
                      <Award className="h-3 w-3" />
                      +{kudos.points}  {tr("pts")}
                    </span>
                  )}
                </div>

                <p className="mt-3 text-sm text-gray-700 leading-relaxed">{kudos.message}</p>
                {kudos.sender_id > 0 && kudos.sender_id === user?.empcloudUserId && (
                  <button
                    onClick={() => { setEditingKudos(kudos); setEditMessage(kudos.message); setEditError(null); }}
                    className="mt-3 inline-flex items-center gap-1 rounded px-2 py-1 text-sm text-gray-600 hover:bg-gray-100"
                  >
                    <Edit className="h-4 w-4" />{tr("Edit")}
                  </button>
                )}
                {kudos.sender_id > 0 && kudos.sender_id === user?.empcloudUserId && (
                  <button
                    onClick={() => { setDeletingKudos(kudos); setDeleteError(null); }}
                    className="mt-3 inline-flex items-center gap-1 rounded px-2 py-1 text-sm text-red-600 hover:bg-red-50"
                  >
                    <Trash2 className="h-4 w-4" />{tr("Delete")}
                  </button>
                )}

                {/* Reactions */}
                <div className="mt-4 flex items-center gap-2 border-t border-gray-100 pt-3">
                  {Object.entries(REACTION_ICONS).map(([type, { icon: Icon, label }]) => {
                    const count = counts[type] || 0;
                    const active = userReacted[type] || false;
                    return (
                      <button
                        key={type}
                        onClick={() => handleReaction(kudos.id, type)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                          active
                            ? "bg-amber-100 text-amber-700"
                            : "bg-gray-50 text-gray-500 hover:bg-gray-100",
                        )}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {count > 0 ? count : label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
