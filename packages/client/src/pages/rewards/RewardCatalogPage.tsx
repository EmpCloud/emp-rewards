import { useState, useEffect, useRef } from "react";
import { Gift, Search, ShoppingCart, Coins, Loader2, Plus, AlertCircle } from "lucide-react";
import { apiGet, apiPost } from "@/api/client";
import { useAuthStore } from "@/lib/auth-store";
import type { RewardCatalogItem, PaginatedResponse } from "@emp-rewards/shared";
import { REWARD_CATEGORIES } from "@emp-rewards/shared";
import { tr } from "@/lib/i18n";
import { activeLocale } from "@/lib/utils";
import { PointDebtNotice } from "@/components/PointDebtNotice";

function RewardImage({ imageUrl, name }: { imageUrl: string | null; name: string }) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const source = imageUrl?.trim();

  if (!source || source === failedSource) {
    return <Gift aria-hidden="true" className="h-16 w-16 text-amber-500 dark:text-amber-400" />;
  }

  return (
    <img
      src={source}
      alt={name}
      className="h-full w-full object-cover"
      onError={() => setFailedSource(source)}
    />
  );
}

export function RewardCatalogPage() {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === "org_admin" || user?.role === "hr_admin" || user?.role === "super_admin";

  const [rewards, setRewards] = useState<RewardCatalogItem[]>([]);
  const [balance, setBalance] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [redeemingId, setRedeemingId] = useState<string | null>(null);
  // Redeem confirmation modal (replaces the native confirm())
  const [confirmReward, setConfirmReward] = useState<{ id: string; name: string; points_cost: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const requestSequence = useRef(0);

  // Add reward form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [addingReward, setAddingReward] = useState(false);
  const [addForm, setAddForm] = useState({
    name: "",
    description: "",
    category: "gift_card",
    points_cost: 500,
    quantity_available: "",
    image_url: "",
  });

  const fetchRewards = async () => {
    const request = ++requestSequence.current;
    try {
      setLoading(true);
      const params: Record<string, any> = { page, perPage: 12 };
      if (categoryFilter !== "all") params.category = categoryFilter;
      if (search.trim()) params.q = search.trim();

      const res = await apiGet<PaginatedResponse<RewardCatalogItem>>("/rewards", params);
      if (res.data && request === requestSequence.current) {
        setRewards(res.data.data);
        setTotalPages(res.data.totalPages);
      }
    } catch {
      if (request === requestSequence.current) setError(tr("Failed to load rewards"));
    } finally {
      if (request === requestSequence.current) setLoading(false);
    }
  };

  const fetchBalance = async () => {
    try {
      const res = await apiGet<{ current_balance: number }>("/points/balance");
      if (res.data) {
        setBalance(res.data.current_balance);
      }
    } catch {
      // Balance endpoint may not exist yet — default to 0
    }
  };

  useEffect(() => {
    fetchRewards();
    fetchBalance();
  }, [page, categoryFilter, search]);

  const handleAddReward = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingReward(true);
    setError(null);
    try {
      await apiPost("/rewards", {
        name: addForm.name,
        description: addForm.description || null,
        category: addForm.category,
        points_cost: Number(addForm.points_cost),
        quantity_available: addForm.quantity_available ? Number(addForm.quantity_available) : null,
        image_url: addForm.image_url || null,
      });
      setSuccess(tr("Reward added successfully!"));
      setShowAddForm(false);
      setAddForm({ name: "", description: "", category: "gift_card", points_cost: 500, quantity_available: "", image_url: "" });
      fetchRewards();
    } catch (err: any) {
      setError(err.response?.data?.error?.message || "Failed to add reward");
    } finally {
      setAddingReward(false);
    }
  };

  // Called from the confirmation modal — the modal has already confirmed intent.
  const handleRedeem = async (rewardId: string, rewardName: string) => {
    setConfirmReward(null);
    setRedeemingId(rewardId);
    setError(null);
    setSuccess(null);

    try {
      await apiPost(`/rewards/${rewardId}/redeem`);
      setSuccess(`${tr("Successfully redeemed")} "${rewardName}"!`);
      // Auto-dismiss so a stale banner doesn't linger and look like it
      // applies to the current (now-reduced) balance.
      window.setTimeout(() => setSuccess(null), 4000);
      fetchBalance();
      fetchRewards();
    } catch (err: any) {
      const msg = err.response?.data?.error?.message || "Failed to redeem reward";
      setError(msg);
      window.setTimeout(() => setError(null), 5000);
    } finally {
      setRedeemingId(null);
    }
  };

  const getCategoryLabel = (cat: string) =>
    REWARD_CATEGORIES.find((c) => c.value === cat)?.label || cat;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{tr("Reward Catalog")}</h1>
          <p className="mt-1 text-sm text-gray-500">{tr("Browse and redeem rewards with your points.")}</p>
        </div>
        {isAdmin && (
          <button
            onClick={() => setShowAddForm(!showAddForm)}
            className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 transition-colors"
          >
            <Plus className="h-4 w-4" />
            {showAddForm ? tr("Cancel") : tr("Add Reward")}
          </button>
        )}
      </div>

      {/* Add Reward Form */}
      {showAddForm && isAdmin && (
        <form onSubmit={handleAddReward} className="rounded-xl border border-amber-200 bg-amber-50 p-5 space-y-4">
          <h3 className="text-sm font-semibold text-gray-900">{tr("New Reward")}</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">{tr("Name")}</label>
              <input
                type="text"
                required
                value={addForm.name}
                onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))}
                placeholder={tr("e.g. Amazon Gift Card")}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">{tr("Category")}</label>
              <select
                value={addForm.category}
                onChange={(e) => setAddForm((f) => ({ ...f, category: e.target.value }))}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
              >
                {REWARD_CATEGORIES.map((cat) => (
                  <option key={cat.value} value={cat.value}>{tr(cat.label)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">{tr("Points Cost")}</label>
              <input
                type="number"
                required
                min={1}
                value={addForm.points_cost}
                onChange={(e) => setAddForm((f) => ({ ...f, points_cost: parseInt(e.target.value) || 0 }))}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">{tr("Quantity (blank = unlimited)")}</label>
              <input
                type="number"
                min={0}
                value={addForm.quantity_available}
                onChange={(e) => setAddForm((f) => ({ ...f, quantity_available: e.target.value }))}
                placeholder={tr("Unlimited")}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">{tr("Image URL (optional)")}</label>
              <input
                type="text"
                value={addForm.image_url}
                onChange={(e) => setAddForm((f) => ({ ...f, image_url: e.target.value }))}
                placeholder="https://..."
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">{tr("Description")}</label>
              <input
                type="text"
                value={tr(addForm.description)}
                onChange={(e) => setAddForm((f) => ({ ...f, description: e.target.value }))}
                placeholder={tr("Optional description")}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={addingReward || !addForm.name}
              className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50 transition-colors"
            >
              {addingReward ? tr("Adding...") : tr("Add Reward")}
            </button>
          </div>
        </form>
      )}

      {/* Points Balance Banner */}
      <div className="rounded-lg bg-gradient-to-r from-amber-500 to-amber-600 p-6 text-white shadow-sm">
        <div className="flex items-center gap-3">
          <div className="rounded-full bg-white/20 p-3">
            <Coins className="h-6 w-6" />
          </div>
          <div>
            <p className="text-sm font-medium text-amber-100">{tr("Your Point Balance")}</p>
            <p className="text-3xl font-bold">{balance.toLocaleString(activeLocale())}  {tr("pts")}</p>
          </div>
        </div>
      </div>

      {/* Alerts */}
      <PointDebtNotice balance={balance} />
      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}
      {success && (
        <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-700">
          <ShoppingCart className="h-4 w-4 shrink-0" />
          {success}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            placeholder={tr("Search rewards...")}
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            className="w-full rounded-lg border border-gray-300 py-2 pl-10 pr-4 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) => { setCategoryFilter(e.target.value); setPage(1); }}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
        >
          <option value="all">{tr("All Categories")}</option>
          {REWARD_CATEGORIES.map((cat) => (
            <option key={cat.value} value={cat.value}>
              {tr(cat.label)}
            </option>
          ))}
        </select>
      </div>

      {/* Rewards Grid */}
      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-amber-600" />
        </div>
      ) : rewards.length === 0 ? (
        <div className="rounded-lg border border-gray-200 bg-white p-12 text-center">
          <Gift className="mx-auto h-12 w-12 text-gray-300" />
          <p className="mt-3 text-sm text-gray-500">
            {search || categoryFilter !== "all"
              ? tr("No rewards match your filters.")
              : tr("No rewards available yet.")}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {rewards.map((reward) => {
            const canAfford = balance >= reward.points_cost;
            const outOfStock = reward.quantity_available !== null && reward.quantity_available <= 0;
            const isRedeeming = redeemingId === reward.id;

            return (
              <div
                key={reward.id}
                className="group flex min-w-0 flex-col rounded-lg border border-gray-200 bg-white shadow-sm transition-shadow hover:shadow-md overflow-hidden"
              >
                {/* Image */}
                <div className="relative flex h-40 shrink-0 items-center justify-center bg-gradient-to-br from-brand-50 to-brand-100 dark:from-slate-800 dark:to-slate-900">
                  <RewardImage imageUrl={reward.image_url} name={reward.name} />
                  <span className="absolute top-2 right-2 max-w-[calc(100%-1rem)] truncate rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700 shadow-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                    {tr(getCategoryLabel(reward.category))}
                  </span>
                </div>

                {/* Content */}
                <div className="flex flex-1 flex-col p-4">
                  <h3 className="font-semibold text-gray-900 truncate">{reward.name}</h3>
                  {reward.description && (
                    <p className="mt-1 text-sm text-gray-500 line-clamp-2">
                      {tr(reward.description)}
                    </p>
                  )}

                  <div className="mt-auto flex items-center justify-between pt-3">
                    <div className="flex items-center gap-1.5">
                      <Coins className="h-4 w-4 text-amber-500" />
                      <span className="text-lg font-bold text-amber-600">
                        {reward.points_cost.toLocaleString(activeLocale())}
                      </span>
                      <span className="text-xs text-gray-400">{tr("pts")}</span>
                    </div>
                    {reward.quantity_available !== null && (
                      <span
                        className={`text-xs font-medium ${
                          reward.quantity_available <= 0
                            ? "text-red-500"
                            : reward.quantity_available <= 5
                              ? "text-amber-500"
                              : "text-gray-400"
                        }`}
                      >
                        {reward.quantity_available <= 0
                          ? tr("Out of stock")
                          : `${reward.quantity_available} left`}
                      </span>
                    )}
                  </div>

                  <button
                    onClick={() => setConfirmReward({ id: reward.id, name: reward.name, points_cost: reward.points_cost })}
                    disabled={!canAfford || outOfStock || isRedeeming}
                    className={`mt-4 w-full rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                      !canAfford || outOfStock
                        ? "cursor-not-allowed bg-gray-100 text-gray-400"
                        : "bg-amber-600 text-white hover:bg-amber-700"
                    }`}
                  >
                    {isRedeeming ? (
                      <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                    ) : outOfStock ? (
                      tr("Out of Stock")
                    ) : !canAfford ? (
                      tr("Insufficient Points")
                    ) : (
                      <span className="flex items-center justify-center gap-2">
                        <ShoppingCart className="h-4 w-4" />

                        {tr("Redeem")}
                      </span>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <button
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page === 1}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >

            {tr("Previous")}
          </button>
          <span className="text-sm text-gray-500">

            {tr("Page")} {page}  {tr("of")} {totalPages}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page === totalPages}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >

            {tr("Next")}
          </button>
        </div>
      )}

      {/* Redeem confirmation modal (replaces the native confirm dialog) */}
      {confirmReward && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-gray-900">{tr("Redeem Reward?")}</h3>
            <p className="mt-2 text-sm text-gray-600">

              {tr("You're about to redeem")} <span className="font-semibold">{confirmReward.name}</span>.
            </p>
            <div className="mt-4 space-y-1.5 rounded-lg bg-amber-50 p-3 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-600">{tr("Cost")}</span>
                <span className="font-semibold text-amber-700">
                  {confirmReward.points_cost.toLocaleString(activeLocale())}  {tr("pts")}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600">{tr("Your balance")}</span>
                <span className="font-medium text-gray-900">{balance.toLocaleString(activeLocale())}  {tr("pts")}</span>
              </div>
              <div className="flex justify-between border-t border-amber-100 pt-1.5">
                <span className="text-gray-600">{tr("Balance after")}</span>
                <span className="font-semibold text-gray-900">
                  {(balance - confirmReward.points_cost).toLocaleString(activeLocale())}  {tr("pts")}
                </span>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-3">
              <button
                onClick={() => setConfirmReward(null)}
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >

                {tr("Cancel")}
              </button>
              <button
                onClick={() => handleRedeem(confirmReward.id, confirmReward.name)}
                className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
              >

                {tr("Confirm Redeem")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
