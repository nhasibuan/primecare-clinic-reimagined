import { useAuth } from "@/_core/hooks/useAuth";
import DashboardLayout from "@/components/DashboardLayout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import {
  CheckCircle2,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Shield,
  ShieldOff,
  Trash2,
  Users,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

/**
 * Administrator & user management.
 *
 * Local accounts (username + password) are created here; OAuth users appear
 * read-only. The environment bootstrap account is labelled and cannot be
 * renamed, re-passworded or deleted from the panel.
 */

type Role = "admin" | "user";
type UserRow = {
  id: number;
  openId: string;
  username: string | null;
  name: string | null;
  email: string | null;
  role: Role;
  hasPassword: boolean;
  lastSignedIn: Date;
};

const BOOTSTRAP_OPEN_ID = "local-admin";
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;

function usernameError(value: string): string | null {
  if (!USERNAME_PATTERN.test(value)) {
    return "3–32 karakter: huruf kecil, angka, titik, garis bawah, tanda hubung.";
  }
  return null;
}

export default function UsersAdmin() {
  const { user, loading } = useAuth();
  const isAdmin = user?.role === "admin";
  const utils = trpc.useUtils();

  const { data: usersList, isLoading: usersLoading } =
    trpc.admin.listUsers.useQuery(undefined, { enabled: isAdmin });

  const [createForm, setCreateForm] = useState({
    username: "",
    name: "",
    password: "",
    role: "user" as Role,
  });
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [editForm, setEditForm] = useState({
    username: "",
    name: "",
    password: "",
    role: "user" as Role,
  });

  const refresh = () => utils.admin.listUsers.invalidate();

  const createUser = trpc.admin.createUser.useMutation({
    onSuccess: async () => {
      await refresh();
      setCreateForm({ username: "", name: "", password: "", role: "user" });
      toast.success("Pengguna dibuat. Mereka bisa masuk di /login.");
    },
    onError: error => toast.error(error.message),
  });

  const updateUser = trpc.admin.updateUser.useMutation({
    onSuccess: async () => {
      await refresh();
      setEditing(null);
      toast.success("Perubahan pengguna tersimpan.");
    },
    onError: error => toast.error(error.message),
  });

  const deleteUser = trpc.admin.deleteUser.useMutation({
    onSuccess: async () => {
      await refresh();
      toast.success("Pengguna dihapus.");
    },
    onError: error => toast.error(error.message),
  });

  const promoteUser = trpc.admin.promoteUser.useMutation({
    onSuccess: async () => {
      await refresh();
      toast.success("Pengguna dinaikkan menjadi administrator.");
    },
    onError: error => toast.error(error.message),
  });

  const demoteUser = trpc.admin.demoteUser.useMutation({
    onSuccess: async () => {
      await refresh();
      toast.success("Administrator diturunkan menjadi pengguna.");
    },
    onError: error => toast.error(error.message),
  });

  const openEdit = (row: UserRow) => {
    setEditing(row);
    setEditForm({
      username: row.username ?? "",
      name: row.name ?? "",
      password: "",
      role: row.role,
    });
  };

  const createError =
    usernameError(createForm.username) ??
    (createForm.password.length < 8 ? "Password minimal 8 karakter." : null);

  const editError =
    (editing && editing.openId !== BOOTSTRAP_OPEN_ID
      ? usernameError(editForm.username)
      : null) ??
    (editForm.password && editForm.password.length < 8
      ? "Password minimal 8 karakter."
      : null);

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
              Tambah, ubah, atau hapus akun staf. Akun lokal masuk lewat halaman
              /login dengan username dan password.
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
          <>
            <section className="rounded-[28px] border border-[#173047]/10 bg-white p-6 shadow-[0_12px_30px_rgba(23,48,71,.05)] sm:p-8">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="eyebrow">Akun baru</p>
                  <h2 className="mt-3 font-display text-3xl font-semibold tracking-[-.035em]">
                    Tambah pengguna
                  </h2>
                  <p className="mt-2 max-w-2xl text-sm leading-6 text-[#607684]">
                    Username dipakai untuk login dan tidak bisa mengandung
                    spasi. Password minimal 8 karakter; bagikan lewat kanal
                    aman, bukan chat grup.
                  </p>
                </div>
              </div>
              <div className="mt-6 grid gap-4 md:grid-cols-[1fr_1fr_1fr_auto] md:items-end">
                <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
                  Username
                  <input
                    value={createForm.username}
                    onChange={event =>
                      setCreateForm(current => ({
                        ...current,
                        username: event.target.value.toLowerCase(),
                      }))
                    }
                    placeholder="norman"
                    autoComplete="off"
                    className="rounded-xl border border-[#173047]/15 px-4 py-3 text-sm font-normal outline-none focus:border-[#039CB7]"
                  />
                </label>
                <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
                  Nama tampilan
                  <input
                    value={createForm.name}
                    onChange={event =>
                      setCreateForm(current => ({
                        ...current,
                        name: event.target.value,
                      }))
                    }
                    placeholder="Norman"
                    className="rounded-xl border border-[#173047]/15 px-4 py-3 text-sm font-normal outline-none focus:border-[#039CB7]"
                  />
                </label>
                <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
                  Password
                  <input
                    type="password"
                    value={createForm.password}
                    onChange={event =>
                      setCreateForm(current => ({
                        ...current,
                        password: event.target.value,
                      }))
                    }
                    placeholder="min. 8 karakter"
                    autoComplete="new-password"
                    className="rounded-xl border border-[#173047]/15 px-4 py-3 text-sm font-normal outline-none focus:border-[#039CB7]"
                  />
                </label>
                <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
                  Peran
                  <select
                    value={createForm.role}
                    onChange={event =>
                      setCreateForm(current => ({
                        ...current,
                        role: event.target.value as Role,
                      }))
                    }
                    className="rounded-xl border border-[#173047]/15 bg-white px-4 py-3 text-sm font-normal outline-none focus:border-[#039CB7]"
                  >
                    <option value="admin">Administrator</option>
                    <option value="user">Pengguna</option>
                  </select>
                </label>
              </div>
              {createForm.username && createError ? (
                <p className="mt-2 text-xs font-semibold text-rose-700">
                  {createError}
                </p>
              ) : null}
              <button
                onClick={() =>
                  createUser.mutate({
                    username: createForm.username.trim(),
                    name: createForm.name.trim() || undefined,
                    password: createForm.password,
                    role: createForm.role,
                  })
                }
                disabled={
                  createUser.isPending ||
                  Boolean(usernameError(createForm.username)) ||
                  createForm.password.length < 8
                }
                className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#173047] px-5 py-3 text-sm font-bold text-white transition hover:bg-[#244861] disabled:opacity-60"
              >
                {createUser.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus size={16} />
                )}
                Buat pengguna
              </button>
            </section>

            <section className="rounded-[28px] border border-[#173047]/10 bg-white p-6 shadow-[0_12px_30px_rgba(23,48,71,.05)] sm:p-8">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="eyebrow">Pengelolaan administrator</p>
                  <h2 className="mt-3 font-display text-3xl font-semibold tracking-[-.035em]">
                    Daftar pengguna
                  </h2>
                  <p className="mt-2 max-w-2xl text-sm leading-6 text-[#607684]">
                    Peran menentukan akses ke data pasien dan pengaturan klinik.
                    Akun bootstrap (<code>ADMIN_USERNAME</code> /{" "}
                    <code>ADMIN_PASSWORD_HASH</code>) selalu administrator dan
                    kredensialnya hanya bisa dirotasi dari server.
                  </p>
                  <div className="mt-4 max-w-2xl rounded-2xl bg-[#f5fafb] p-4 text-xs leading-6 text-[#607684]">
                    <p className="font-bold text-[#173047]">
                      Merotasi kredensial bootstrap
                    </p>
                    <p className="mt-1">
                      Di server:{" "}
                      <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#173047]">
                        node scripts/setAdminPassword.mjs --generate
                      </code>{" "}
                      → simpan password di password manager →{" "}
                      <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#173047]">
                        sudo systemctl restart primecare
                      </code>
                      . Password hanya ditampilkan sekali; akun staf sebaiknya
                      punya akun sendiri, bukan berbagi akun bootstrap.
                    </p>
                  </div>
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
                  usersList.map(row => {
                    const isSelf = row.id === user?.id;
                    const isBootstrap = row.openId === BOOTSTRAP_OPEN_ID;
                    return (
                      <article
                        key={row.id}
                        className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#173047]/10 bg-[#fbfaf5] p-4"
                      >
                        <div className="flex items-center gap-3">
                          <div className="grid h-10 w-10 place-items-center rounded-full bg-[#eaf9fb] text-[#007f98]">
                            {row.role === "admin" ? (
                              <Shield size={17} />
                            ) : (
                              <Users size={17} />
                            )}
                          </div>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-bold text-[#173047]">
                                {row.name || row.username || row.openId}
                              </p>
                              {row.username ? (
                                <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[11px] font-bold text-[#395568]">
                                  @{row.username}
                                </span>
                              ) : null}
                              {isBootstrap ? (
                                <span className="rounded-full bg-[#fff7e6] px-2 py-0.5 text-[10px] font-bold text-[#8a5a00]">
                                  bootstrap
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 text-xs text-[#607684]">
                              {row.email || "—"} ·{" "}
                              {row.hasPassword
                                ? "Password aktif"
                                : "Tanpa password"}
                              {" · "}Terakhir masuk:{" "}
                              {new Date(row.lastSignedIn).toLocaleString(
                                "id-ID",
                                { dateStyle: "medium", timeStyle: "short" }
                              )}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded-full px-3 py-1 text-xs font-bold ${row.role === "admin" ? "bg-[#eaf9fb] text-[#007f98]" : "bg-slate-100 text-slate-600"}`}
                          >
                            {row.role === "admin"
                              ? "Administrator"
                              : "Pengguna"}
                          </span>
                          {row.role === "admin" ? (
                            <button
                              onClick={() =>
                                demoteUser.mutate({ userId: row.id })
                              }
                              disabled={
                                demoteUser.isPending || isSelf || isBootstrap
                              }
                              title={
                                isSelf
                                  ? "Tidak bisa menurunkan akun yang sedang dipakai"
                                  : isBootstrap
                                    ? "Akun bootstrap selalu administrator"
                                    : undefined
                              }
                              className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-white px-3 py-1.5 text-xs font-bold text-rose-700 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <ShieldOff size={13} /> Turunkan
                            </button>
                          ) : (
                            <button
                              onClick={() =>
                                promoteUser.mutate({ userId: row.id })
                              }
                              disabled={promoteUser.isPending}
                              className="inline-flex items-center gap-1.5 rounded-full border border-[#039CB7]/30 bg-white px-3 py-1.5 text-xs font-bold text-[#007f98] transition hover:bg-[#eafdff] disabled:opacity-50"
                            >
                              <Shield size={13} /> Naikkan
                            </button>
                          )}
                          {!isBootstrap ? (
                            <button
                              onClick={() => openEdit(row)}
                              className="inline-flex items-center gap-1.5 rounded-full border border-[#173047]/15 bg-white px-3 py-1.5 text-xs font-bold text-[#173047] transition hover:border-[#039CB7] hover:text-[#007f98]"
                            >
                              <Pencil size={13} /> Edit
                            </button>
                          ) : null}
                          <button
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Hapus pengguna "${row.username ?? row.name ?? row.openId}"? Tindakan ini permanen.`
                                )
                              ) {
                                deleteUser.mutate({ userId: row.id });
                              }
                            }}
                            disabled={
                              deleteUser.isPending || isSelf || isBootstrap
                            }
                            title={
                              isSelf
                                ? "Tidak bisa menghapus akun yang sedang dipakai"
                                : isBootstrap
                                  ? "Akun bootstrap tidak bisa dihapus"
                                  : undefined
                            }
                            className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-white px-3 py-1.5 text-xs font-bold text-rose-700 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Trash2 size={13} /> Hapus
                          </button>
                        </div>
                      </article>
                    );
                  })
                ) : (
                  <div className="rounded-2xl bg-[#f5fafb] p-6 text-sm leading-6 text-[#607684]">
                    <CheckCircle2 className="mr-2 inline-block h-4 w-4 text-[#039CB7]" />
                    Belum ada pengguna yang terdaftar.
                  </div>
                )}
              </div>
            </section>
          </>
        )}
      </div>

      <Dialog
        open={Boolean(editing)}
        onOpenChange={open => !open && setEditing(null)}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound size={18} className="text-[#039CB7]" />
              Edit pengguna
            </DialogTitle>
            <DialogDescription>
              Kosongkan password jika tidak ingin mengubahnya. Perubahan nama
              pengguna langsung berlaku untuk login berikutnya.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
              Username
              <input
                value={editForm.username}
                onChange={event =>
                  setEditForm(current => ({
                    ...current,
                    username: event.target.value.toLowerCase(),
                  }))
                }
                className="rounded-xl border border-[#173047]/15 px-4 py-3 text-sm font-normal outline-none focus:border-[#039CB7]"
              />
            </label>
            <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
              Nama tampilan
              <input
                value={editForm.name}
                onChange={event =>
                  setEditForm(current => ({
                    ...current,
                    name: event.target.value,
                  }))
                }
                className="rounded-xl border border-[#173047]/15 px-4 py-3 text-sm font-normal outline-none focus:border-[#039CB7]"
              />
            </label>
            <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
              Password baru (opsional)
              <input
                type="password"
                value={editForm.password}
                onChange={event =>
                  setEditForm(current => ({
                    ...current,
                    password: event.target.value,
                  }))
                }
                placeholder="Kosongkan jika tidak diubah"
                autoComplete="new-password"
                className="rounded-xl border border-[#173047]/15 px-4 py-3 text-sm font-normal outline-none focus:border-[#039CB7]"
              />
            </label>
            <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
              Peran
              <select
                value={editForm.role}
                onChange={event =>
                  setEditForm(current => ({
                    ...current,
                    role: event.target.value as Role,
                  }))
                }
                className="rounded-xl border border-[#173047]/15 bg-white px-4 py-3 text-sm font-normal outline-none focus:border-[#039CB7]"
              >
                <option value="admin">Administrator</option>
                <option value="user">Pengguna</option>
              </select>
            </label>
            {editError ? (
              <p className="text-xs font-semibold text-rose-700">{editError}</p>
            ) : null}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                onClick={() => setEditing(null)}
                className="rounded-full border border-[#173047]/15 px-4 py-2.5 text-sm font-bold text-[#173047] transition hover:border-[#039CB7]"
              >
                Batal
              </button>
              <button
                onClick={() =>
                  editing &&
                  updateUser.mutate({
                    userId: editing.id,
                    username: editForm.username.trim(),
                    name: editForm.name.trim() || null,
                    role: editForm.role,
                    password: editForm.password || undefined,
                  })
                }
                disabled={updateUser.isPending || Boolean(editError)}
                className="inline-flex items-center gap-2 rounded-full bg-[#173047] px-5 py-2.5 text-sm font-bold text-white transition hover:bg-[#244861] disabled:opacity-60"
              >
                {updateUser.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : null}
                Simpan perubahan
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </DashboardLayout>
  );
}
