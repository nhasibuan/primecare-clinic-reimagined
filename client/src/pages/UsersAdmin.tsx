import { useAuth } from "@/_core/hooks/useAuth";
import DashboardLayout from "@/components/DashboardLayout";
import { trpc } from "@/lib/trpc";
import { CheckCircle2, Loader2, Shield, ShieldOff, Users } from "lucide-react";
import { toast } from "sonner";

/**
 * Administrator & user management, split out of the clinic CMS page.
 *
 * A dedicated route keeps the content editor focused and gives role changes
 * their own URL (/admin/users) that can be bookmarked or linked from ops notes.
 */
export default function UsersAdmin() {
  const { user, loading } = useAuth();
  const isAdmin = user?.role === "admin";

  const {
    data: usersList,
    isLoading: usersLoading,
    refetch: refetchUsers,
  } = trpc.admin.listUsers.useQuery(undefined, { enabled: isAdmin });

  const promoteUserMutation = trpc.admin.promoteUser.useMutation({
    onSuccess: async () => {
      await refetchUsers();
      toast.success("Pengguna dinaikkan menjadi administrator.");
    },
    onError: error => toast.error(error.message),
  });

  const demoteUserMutation = trpc.admin.demoteUser.useMutation({
    onSuccess: async () => {
      await refetchUsers();
      toast.success("Administrator diturunkan menjadi pengguna.");
    },
    onError: error => toast.error(error.message),
  });

  if (loading) {
    return (
      <DashboardLayout>
        <div className="grid min-h-[60vh] place-items-center">
          <Loader2 className="animate-spin text-[#039CB7]" />
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="mx-auto max-w-6xl space-y-8 pb-12 text-[#173047]">
        <header className="flex flex-wrap items-end justify-between gap-5 rounded-[28px] bg-[#173047] px-7 py-8 text-white shadow-[0_18px_44px_rgba(23,48,71,.18)]">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[.16em] text-[#84e2ec]">
              Klinik Berkat Insani
            </p>
            <h1 className="mt-2 font-display text-4xl font-semibold tracking-[-.04em]">
              Pengguna &amp; akses
            </h1>
            <p className="mt-3 max-w-xl text-sm leading-6 text-white/75">
              Kelola hak akses administrator. Hanya administrator yang dapat
              membuka panel ini dan mengubah peran pengguna lain.
            </p>
          </div>
          <a
            href="/admin"
            className="inline-flex items-center gap-2 rounded-full border border-white/30 px-4 py-2.5 text-sm font-bold transition hover:bg-white hover:text-[#173047]"
          >
            &larr; Kembali ke Ruang kelola konten
          </a>
        </header>

        {!isAdmin ? (
          <div className="rounded-3xl border border-amber-200 bg-amber-50 p-7 text-amber-900">
            <h2 className="font-display text-2xl font-semibold">
              Akses administrator diperlukan
            </h2>
            <p className="mt-2 text-sm leading-6">
              Masuk dengan akun pemilik proyek untuk mengelola pengguna.
            </p>
          </div>
        ) : (
          <section className="rounded-[28px] border border-[#173047]/10 bg-white p-6 shadow-[0_12px_30px_rgba(23,48,71,.05)] sm:p-8">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="eyebrow">Pengelolaan administrator</p>
                <h2 className="mt-3 font-display text-3xl font-semibold tracking-[-.035em]">
                  Daftar pengguna
                </h2>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-[#607684]">
                  Peran menentukan akses ke data pasien dan pengaturan klinik.
                  Perubahan berlaku pada permintaan berikutnya; pengguna yang
                  sedang aktif tidak dipaksa keluar.
                </p>
              </div>
              <span className="rounded-full bg-[#eaf9fb] px-3 py-1.5 text-xs font-bold text-[#007f98]">
                {usersList?.filter(u => u.role === "admin").length ?? 0} admin
              </span>
            </div>
            <div className="mt-7 grid gap-3">
              {usersLoading ? (
                <div className="grid min-h-28 place-items-center rounded-2xl bg-[#f5fafb]">
                  <Loader2 className="animate-spin text-[#039CB7]" />
                </div>
              ) : usersList?.length ? (
                usersList.map(u => (
                  <article
                    key={u.id}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#173047]/10 bg-[#fbfaf5] p-4"
                  >
                    <div className="flex items-center gap-3">
                      <div className="grid h-10 w-10 place-items-center rounded-full bg-[#eaf9fb] text-[#007f98]">
                        {u.role === "admin" ? (
                          <Shield size={17} />
                        ) : (
                          <Users size={17} />
                        )}
                      </div>
                      <div>
                        <p className="text-sm font-bold text-[#173047]">
                          {u.name || u.email || u.openId.slice(0, 12)}
                        </p>
                        <p className="mt-0.5 text-xs text-[#607684]">
                          {u.email || "—"} · Terakhir masuk:{" "}
                          {new Date(u.lastSignedIn).toLocaleString("id-ID", {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-3 py-1 text-xs font-bold ${u.role === "admin" ? "bg-[#eaf9fb] text-[#007f98]" : "bg-slate-100 text-slate-600"}`}
                      >
                        {u.role === "admin" ? "Administrator" : "Pengguna"}
                      </span>
                      {u.role === "admin" ? (
                        <button
                          onClick={() =>
                            demoteUserMutation.mutate({ userId: u.id })
                          }
                          disabled={
                            demoteUserMutation.isPending || u.id === user?.id
                          }
                          title={
                            u.id === user?.id
                              ? "Tidak bisa menurunkan akun yang sedang dipakai"
                              : undefined
                          }
                          className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-white px-3 py-1.5 text-xs font-bold text-rose-700 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <ShieldOff size={13} /> Turunkan
                        </button>
                      ) : (
                        <button
                          onClick={() =>
                            promoteUserMutation.mutate({ userId: u.id })
                          }
                          disabled={promoteUserMutation.isPending}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[#039CB7]/30 bg-white px-3 py-1.5 text-xs font-bold text-[#007f98] transition hover:bg-[#eafdff] disabled:opacity-50"
                        >
                          <Shield size={13} /> Naikkan
                        </button>
                      )}
                    </div>
                  </article>
                ))
              ) : (
                <div className="rounded-2xl bg-[#f5fafb] p-6 text-sm leading-6 text-[#607684]">
                  <CheckCircle2 className="mr-2 inline-block h-4 w-4 text-[#039CB7]" />
                  Belum ada pengguna yang terdaftar.
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </DashboardLayout>
  );
}
