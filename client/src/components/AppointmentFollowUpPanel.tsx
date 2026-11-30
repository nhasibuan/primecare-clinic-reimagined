import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { DEFAULT_WHATSAPP_SIGNATURE } from "@/const";
import {
  CheckCircle2,
  Eye,
  FileText,
  History,
  Loader2,
  MessageCircle,
  RotateCcw,
  SlidersHorizontal,
  User,
} from "lucide-react";
import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { toast } from "sonner";
import AllAppointmentsReportDialog from "./AllAppointmentsReportDialog";
import PatientDataDialog from "./PatientDataDialog";
import PatientReportDialog from "./PatientReportDialog";
import WhatsAppFollowUpDialog from "./WhatsAppFollowUpDialog";

type FollowUpActivityStatusFilter = "all" | "draft_copied" | "whatsapp_opened";

type AppointmentReportList = ComponentProps<
  typeof AllAppointmentsReportDialog
>["requests"];

function getInitialActivityStatusFilter(): FollowUpActivityStatusFilter {
  const value = new URLSearchParams(window.location.search).get(
    "activityStatus"
  );
  return value === "draft_copied" || value === "whatsapp_opened"
    ? value
    : "all";
}

/**
 * Appointment follow-up: incoming requests and the WhatsApp activity log.
 *
 * Lives on the OSD operations page (/admin/osd) because the same staff shift
 * works the waiting-room queue and calls back the people who just booked.
 * It owns its own queries/mutations so the content CMS page stays focused on
 * profiles, services, schedule and media.
 */
export default function AppointmentFollowUpPanel() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const utils = trpc.useUtils();

  const { data: signature } = trpc.appointments.signatureTemplate.useQuery(
    undefined,
    { enabled: isAdmin }
  );
  const { data: appointmentRequests, isLoading: appointmentRequestsLoading } =
    trpc.appointments.list.useQuery(undefined, { enabled: isAdmin });

  const [followUpRequest, setFollowUpRequest] = useState<{
    id: number;
    fullName: string;
    contactNumber: string;
    service: string;
    preferredDate: string;
  } | null>(null);
  const [signatureTemplate, setSignatureTemplate] = useState(
    DEFAULT_WHATSAPP_SIGNATURE
  );
  const [activityStatusFilter, setActivityStatusFilter] =
    useState<FollowUpActivityStatusFilter>(getInitialActivityStatusFilter);
  const [activityStartDate, setActivityStartDate] = useState(
    () => new URLSearchParams(window.location.search).get("activityStart") ?? ""
  );
  const [activityEndDate, setActivityEndDate] = useState(
    () => new URLSearchParams(window.location.search).get("activityEnd") ?? ""
  );
  const [patientDataDialog, setPatientDataDialog] = useState<{
    id: number;
    data: {
      nik?: string;
      tempatLahir?: string;
      tanggalLahir?: string;
      alamatLengkap?: string;
      agama?: string;
      email?: string;
      instagramUrl?: string;
    };
  } | null>(null);
  const [reportDialog, setReportDialog] = useState<{
    id: number;
    fullName: string;
    service: string;
    preferredDate: string;
    preferredTime?: string;
    status: string;
    data: {
      nik?: string;
      tempatLahir?: string;
      tanggalLahir?: string;
      alamatLengkap?: string;
      agama?: string;
      email?: string;
      instagramUrl?: string;
    };
  } | null>(null);
  const [allReportDialog, setAllReportDialog] = useState<AppointmentReportList>(
    []
  );

  const activityDateRangeInvalid = Boolean(
    activityStartDate && activityEndDate && activityStartDate > activityEndDate
  );
  const activityHistoryQueryInput = useMemo(
    () => ({
      messageStatus:
        activityStatusFilter === "all" ? undefined : activityStatusFilter,
      startAt: activityStartDate
        ? new Date(`${activityStartDate}T00:00:00`)
        : undefined,
      endAt: activityEndDate
        ? new Date(`${activityEndDate}T23:59:59.999`)
        : undefined,
    }),
    [activityEndDate, activityStartDate, activityStatusFilter]
  );
  const { data: followUpActivities, isLoading: followUpActivitiesLoading } =
    trpc.appointments.listFollowUpActivities.useQuery(
      activityHistoryQueryInput,
      { enabled: isAdmin && !activityDateRangeInvalid }
    );

  useEffect(() => {
    if (signature?.content) setSignatureTemplate(signature.content);
  }, [signature?.content]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (activityStatusFilter === "all") params.delete("activityStatus");
    else params.set("activityStatus", activityStatusFilter);
    if (activityStartDate) params.set("activityStart", activityStartDate);
    else params.delete("activityStart");
    if (activityEndDate) params.set("activityEnd", activityEndDate);
    else params.delete("activityEnd");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}`
    );
  }, [activityEndDate, activityStartDate, activityStatusFilter]);

  useEffect(() => {
    const followUpId = Number(
      new URLSearchParams(window.location.search).get("followup")
    );
    if (!followUpId || !appointmentRequests?.length) return;
    const request = appointmentRequests.find(item => item.id === followUpId);
    if (request) {
      setFollowUpRequest({
        id: request.id,
        fullName: request.fullName,
        contactNumber: request.contactNumber,
        service: request.service,
        preferredDate: request.preferredDate,
      });
    }
  }, [appointmentRequests]);

  const updateAppointmentStatus = trpc.appointments.updateStatus.useMutation({
    onSuccess: async () => {
      await utils.appointments.list.invalidate();
      toast.success("Status permintaan diperbarui.");
    },
    onError: error => toast.error(error.message),
  });

  // Moving a request to "contacted" puts the patient in today's OSD queue.
  const addQueueMutation = trpc.queue.add.useMutation({
    onSuccess: data => {
      if (data.duplicate) {
        toast.info(
          `Pasien sudah ada di antrean dengan nomor ${data.queueNumber}.`
        );
      } else {
        toast.success(
          `Ditambahkan ke antrean dengan nomor ${data.queueNumber}.`
        );
      }
      utils.queue.list.invalidate();
    },
    onError: err => toast.error(err.message),
  });

  const recordFollowUpActivity =
    trpc.appointments.recordFollowUpActivity.useMutation({
      onSuccess: async () => {
        await utils.appointments.listFollowUpActivities.invalidate();
      },
      onError: error =>
        toast.error(
          `Aktivitas tindak lanjut tidak tersimpan: ${error.message}`
        ),
    });

  const followUpActivitySummary = followUpActivities?.reduce(
    (summary, activity) => ({
      count: summary.count + 1,
      totalLength: summary.totalLength + activity.finalDraftLength,
    }),
    { count: 0, totalLength: 0 }
  );
  const averageFollowUpDraftLength = followUpActivitySummary?.count
    ? Math.round(
        followUpActivitySummary.totalLength / followUpActivitySummary.count
      )
    : 0;
  const hasActivityFilters =
    activityStatusFilter !== "all" ||
    Boolean(activityStartDate) ||
    Boolean(activityEndDate);
  const resetActivityFilters = () => {
    setActivityStatusFilter("all");
    setActivityStartDate("");
    setActivityEndDate("");
  };

  return (
    <>
      <section className="rounded-[28px] border border-[#173047]/10 bg-white p-6 shadow-[0_12px_30px_rgba(23,48,71,.05)] sm:p-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Permintaan kunjungan</p>
            <h2 className="mt-3 font-display text-3xl font-semibold tracking-[-.035em]">
              Antrean yang perlu ditindaklanjuti
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[#607684]">
              Data ini hanya untuk menghubungi pemohon terkait jadwal. Jangan
              menambahkan catatan klinis atau data medis di luar proses yang
              disetujui.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="rounded-full bg-[#eef8f8] px-3 py-1.5 text-xs font-bold text-[#007f98]">
              {appointmentRequests?.length ?? 0} tersimpan
            </span>
            <button
              onClick={() => setAllReportDialog(appointmentRequests ?? [])}
              disabled={!appointmentRequests?.length}
              className="inline-flex items-center gap-2 rounded-full border border-[#173047]/15 bg-white px-4 py-2 text-sm font-bold text-[#173047] transition hover:border-[#039CB7] hover:text-[#007f98] disabled:opacity-60"
            >
              <FileText size={16} /> Lihat seluruh laporan
            </button>
          </div>
        </div>
        <div className="mt-7 grid gap-4">
          {appointmentRequestsLoading ? (
            <div className="grid min-h-28 place-items-center rounded-2xl bg-[#f5fafb]">
              <Loader2 className="animate-spin text-[#039CB7]" />
            </div>
          ) : appointmentRequests?.length ? (
            appointmentRequests.map(request => (
              <article
                key={request.id}
                className="rounded-2xl border border-[#173047]/10 bg-[#fbfaf5] p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="font-display text-xl font-semibold">
                      {request.fullName}
                    </p>
                    <p className="mt-1 text-sm text-[#607684]">
                      {request.service} · Pilihan tanggal:{" "}
                      {new Date(
                        `${request.preferredDate}T00:00:00`
                      ).toLocaleDateString("id-ID", {
                        day: "numeric",
                        month: "long",
                        year: "numeric",
                      })}
                      {request.preferredTime
                        ? ` · Jam pilihan: ${request.preferredTime}`
                        : ""}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-bold ${request.status === "new" ? "bg-amber-100 text-amber-800" : request.status === "contacted" ? "bg-[#eaf9fb] text-[#007f98]" : "bg-slate-100 text-slate-600"}`}
                  >
                    {request.status === "new"
                      ? "Baru"
                      : request.status === "contacted"
                        ? "Dihubungi"
                        : "Selesai"}
                  </span>
                </div>
                {request.note ? (
                  <p className="mt-4 rounded-xl bg-white p-3 text-sm leading-6 text-[#395568]">
                    {request.note}
                  </p>
                ) : null}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <button
                    onClick={() =>
                      setFollowUpRequest({
                        id: request.id,
                        fullName: request.fullName,
                        contactNumber: request.contactNumber,
                        service: request.service,
                        preferredDate: request.preferredDate,
                      })
                    }
                    className="inline-flex items-center gap-2 rounded-full bg-[#eaf9fb] px-4 py-2 text-sm font-bold text-[#007f98] transition hover:bg-[#d7f4f7]"
                  >
                    <MessageCircle size={16} /> Draf WhatsApp
                  </button>
                  <button
                    onClick={() =>
                      setPatientDataDialog({
                        id: request.id,
                        data: {
                          nik: request.nik ?? undefined,
                          tempatLahir: request.tempatLahir ?? undefined,
                          tanggalLahir: request.tanggalLahir ?? undefined,
                          alamatLengkap: request.alamatLengkap ?? undefined,
                          agama: request.agama ?? undefined,
                          email: request.email ?? undefined,
                          instagramUrl: request.instagramUrl ?? undefined,
                        },
                      })
                    }
                    className="inline-flex items-center gap-2 rounded-full border border-[#173047]/15 bg-white px-4 py-2 text-sm font-bold text-[#173047] transition hover:border-[#039CB7] hover:text-[#007f98]"
                  >
                    <User size={16} /> Lengkapi data
                  </button>
                  <button
                    onClick={() =>
                      setReportDialog({
                        id: request.id,
                        fullName: request.fullName,
                        service: request.service,
                        preferredDate: request.preferredDate,
                        preferredTime: request.preferredTime ?? undefined,
                        status: request.status,
                        data: {
                          nik: request.nik ?? undefined,
                          tempatLahir: request.tempatLahir ?? undefined,
                          tanggalLahir: request.tanggalLahir ?? undefined,
                          alamatLengkap: request.alamatLengkap ?? undefined,
                          agama: request.agama ?? undefined,
                          email: request.email ?? undefined,
                          instagramUrl: request.instagramUrl ?? undefined,
                        },
                      })
                    }
                    className="inline-flex items-center gap-2 rounded-full border border-[#173047]/15 bg-white px-4 py-2 text-sm font-bold text-[#173047] transition hover:border-[#039CB7] hover:text-[#007f98]"
                  >
                    <Eye size={16} /> Lihat laporan
                  </button>
                  <label className="flex items-center gap-2 text-sm font-bold text-[#395568]">
                    Status
                    <select
                      value={request.status}
                      disabled={
                        updateAppointmentStatus.isPending ||
                        addQueueMutation.isPending
                      }
                      onChange={event => {
                        const newStatus = event.target.value as
                          | "new"
                          | "contacted"
                          | "closed";
                        updateAppointmentStatus.mutate({
                          id: request.id,
                          status: newStatus,
                        });
                        if (newStatus === "contacted") {
                          addQueueMutation.mutate({
                            patientName: request.fullName,
                            poli: request.service,
                            doctorName: "-",
                            appointmentRequestId: request.id,
                          });
                        }
                      }}
                      className="rounded-lg border border-[#173047]/15 bg-white px-2 py-1.5 text-sm font-medium outline-none focus:border-[#039CB7]"
                    >
                      <option value="new">Baru</option>
                      <option value="contacted">Dihubungi</option>
                      <option value="closed">Selesai</option>
                    </select>
                  </label>
                </div>
              </article>
            ))
          ) : (
            <div className="rounded-2xl bg-[#f5fafb] p-6 text-sm leading-6 text-[#607684]">
              <CheckCircle2 className="mr-2 inline-block h-4 w-4 text-[#039CB7]" />
              Belum ada permintaan kunjungan yang tersimpan.
            </div>
          )}
        </div>
      </section>

      <section className="rounded-[28px] border border-[#173047]/10 bg-[#eef8f8] p-6 shadow-[0_12px_30px_rgba(23,48,71,.05)] sm:p-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Riwayat tindak lanjut WhatsApp</p>
            <h2 className="mt-3 font-display text-3xl font-semibold tracking-[-.035em]">
              Aktivitas dan panjang draf akhir
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[#607684]">
              Riwayat ini mencatat status tindakan dan jumlah karakter saat staf
              menyalin draf atau membuka WhatsApp. Isi pesan dan catatan pemohon
              tidak disimpan.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="rounded-full bg-white px-3 py-1.5 text-xs font-bold text-[#007f98]">
              {followUpActivities?.length ?? 0} aktivitas{" "}
              {hasActivityFilters ? "terfilter" : "tersimpan"}
            </span>
            <span className="rounded-full bg-white px-3 py-1.5 text-xs font-bold text-[#173047]">
              Rata-rata {averageFollowUpDraftLength.toLocaleString("id-ID")}{" "}
              karakter
            </span>
          </div>
        </div>
        <fieldset className="mt-6 grid gap-3 rounded-2xl border border-[#173047]/10 bg-white p-4 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_auto] lg:items-end">
          <legend className="flex items-center gap-2 px-1 text-sm font-bold text-[#173047]">
            <SlidersHorizontal size={15} className="text-[#007f98]" /> Filter
            aktivitas
          </legend>
          <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
            Status aktivitas
            <select
              value={activityStatusFilter}
              onChange={event =>
                setActivityStatusFilter(
                  event.target.value as FollowUpActivityStatusFilter
                )
              }
              className="rounded-xl border border-[#173047]/15 bg-white px-3 py-2.5 text-sm font-medium text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
            >
              <option value="all">Semua status</option>
              <option value="draft_copied">Draf disalin</option>
              <option value="whatsapp_opened">WhatsApp dibuka</option>
            </select>
          </label>
          <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
            Dari tanggal
            <input
              type="date"
              value={activityStartDate}
              onChange={event => setActivityStartDate(event.target.value)}
              className="rounded-xl border border-[#173047]/15 bg-white px-3 py-2.5 text-sm font-medium text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
            />
          </label>
          <label className="grid gap-1.5 text-xs font-bold text-[#395568]">
            Sampai tanggal
            <input
              type="date"
              value={activityEndDate}
              onChange={event => setActivityEndDate(event.target.value)}
              className="rounded-xl border border-[#173047]/15 bg-white px-3 py-2.5 text-sm font-medium text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
            />
          </label>
          <button
            type="button"
            onClick={resetActivityFilters}
            disabled={!hasActivityFilters}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#173047]/15 px-4 py-2.5 text-sm font-bold text-[#173047] transition hover:border-[#039CB7] hover:text-[#007f98] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <RotateCcw size={15} /> Reset
          </button>
        </fieldset>
        {activityDateRangeInvalid ? (
          <p className="mt-3 rounded-xl bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">
            Tanggal mulai tidak boleh setelah tanggal akhir.
          </p>
        ) : null}
        <div className="mt-7 grid gap-3">
          {followUpActivitiesLoading ? (
            <div className="grid min-h-24 place-items-center rounded-2xl bg-white">
              <Loader2 className="animate-spin text-[#039CB7]" />
            </div>
          ) : followUpActivities?.length ? (
            followUpActivities.map(activity => (
              <article
                key={activity.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#173047]/10 bg-white p-4"
              >
                <div className="flex items-center gap-3">
                  <div className="grid h-10 w-10 place-items-center rounded-full bg-[#eaf9fb] text-[#007f98]">
                    <History size={17} />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-[#173047]">
                      {activity.messageStatus === "draft_copied"
                        ? "Draf disalin"
                        : "WhatsApp dibuka"}
                    </p>
                    <p className="mt-1 text-xs text-[#607684]">
                      Permintaan #{activity.appointmentRequestId} ·{" "}
                      {new Date(activity.createdAt).toLocaleString("id-ID", {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-sm font-bold text-[#173047]">
                    {activity.finalDraftLength.toLocaleString("id-ID")} karakter
                  </p>
                  <p className="mt-1 text-xs font-semibold text-[#007f98]">
                    Status pesan tercatat
                  </p>
                </div>
              </article>
            ))
          ) : (
            <div className="rounded-2xl bg-white p-6 text-sm leading-6 text-[#607684]">
              <CheckCircle2 className="mr-2 inline-block h-4 w-4 text-[#039CB7]" />
              {hasActivityFilters
                ? "Tidak ada aktivitas yang sesuai dengan filter saat ini."
                : "Belum ada aktivitas tindak lanjut. Riwayat dibuat saat staf menyalin draf atau membuka WhatsApp."}
            </div>
          )}
        </div>
      </section>

      <WhatsAppFollowUpDialog
        request={followUpRequest}
        signatureTemplate={signatureTemplate}
        onOpenChange={open => {
          if (!open) setFollowUpRequest(null);
        }}
        onRecordActivity={activity => recordFollowUpActivity.mutate(activity)}
      />
      {patientDataDialog && (
        <PatientDataDialog
          requestId={patientDataDialog.id}
          initialData={patientDataDialog.data}
          onOpenChange={open => {
            if (!open) setPatientDataDialog(null);
          }}
        />
      )}
      {reportDialog && (
        <PatientReportDialog
          requestId={reportDialog.id}
          fullName={reportDialog.fullName}
          service={reportDialog.service}
          preferredDate={reportDialog.preferredDate}
          preferredTime={reportDialog.preferredTime}
          status={reportDialog.status}
          data={reportDialog.data}
          onOpenChange={open => {
            if (!open) setReportDialog(null);
          }}
        />
      )}
      {allReportDialog.length > 0 && (
        <AllAppointmentsReportDialog
          requests={allReportDialog}
          totals={{
            total: allReportDialog.length,
            new: allReportDialog.filter(r => r.status === "new").length,
            contacted: allReportDialog.filter(r => r.status === "contacted")
              .length,
            closed: allReportDialog.filter(r => r.status === "closed").length,
            updatedToday: 0,
          }}
          onOpenChange={open => {
            if (!open) setAllReportDialog([]);
          }}
        />
      )}
    </>
  );
}
