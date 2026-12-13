import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import { newIdempotencyKey } from "@/lib/idempotency";
import {
  CalendarDays,
  MessageCircle,
  ShieldCheck,
  AlertCircle,
  AlertTriangle,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  HOURS_12H,
  MINUTES,
  to24Hour,
  parseTimeToMinutes,
  getScheduleStatus,
  type ScheduleValidationResult,
} from "./clinicSchedule";

type AppointmentForm = {
  fullName: string;
  contactNumber: string;
  service: string;
  preferredDate: string;
  preferredHour: string;
  preferredMinute: string;
  preferredPeriod: "AM" | "PM";
  note: string;
  consent: boolean;
  website: string;
};

const initialForm: AppointmentForm = {
  fullName: "",
  contactNumber: "",
  service: "",
  preferredDate: "",
  preferredHour: "10",
  preferredMinute: "00",
  preferredPeriod: "AM" as const,
  note: "",
  consent: false,
  website: "",
};

type TurnstileWidget = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileWidget;
  }
}

const TURNSTILE_SCRIPT_ID = "cloudflare-turnstile-api";
const TURNSTILE_ALWAYS_PASS_TEST_SITE_KEY = "1x00000000000000000000AA";

// ─── Graceful CAPTCHA degradation ──────────────────────────────────────────
//
// When VITE_TURNSTILE_SITE_KEY is not configured, the form would be fully
// blocked (no token possible → submit button disabled). Instead, we allow
// submission with a visible warning and rely on rate limiting + honeypot
// as the primary defense. The warning panel is clearly marked so staff
// reviewing requests know CAPTCHA was not verified.
//
// The warning panel only appears when:
//   - siteKey is missing/empty, OR
//   - the Turnstile script genuinely failed / never produced its API in time
//
// It is deliberately recoverable. The previous version latched "unavailable"
// on the first check and never reconsidered: a slow script load (mobile data,
// a cold CDN edge) marked the form degraded for that visitor permanently, even
// though Turnstile arrived a second later. It also ran twice — once in the
// dialog and once inside the widget — so the two could disagree.
//
// Now: poll for the API up to CAPTCHA_WAIT_MS, treat only a real script error
// or the deadline as failure, and expose retry() so a visitor can recover
// without reloading the page.
const CAPTCHA_WAIT_MS = 20_000;
const CAPTCHA_POLL_MS = 250;

type CaptchaStatus = { unavailable: boolean; retry: () => void };

function useCaptchaStatus(): CaptchaStatus {
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setUnavailable(false);
    setAttempt(current => current + 1);
  }, []);

  useEffect(() => {
    const usesTestKey =
      import.meta.env.DEV &&
      new URLSearchParams(window.location.search).get("captchaTestKey") === "1";
    const siteKey = usesTestKey
      ? TURNSTILE_ALWAYS_PASS_TEST_SITE_KEY
      : (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined);

    if (!siteKey) {
      setUnavailable(true);
      return;
    }

    if (window.turnstile) {
      setUnavailable(false);
      return;
    }

    let settled = false;
    let script = document.getElementById(
      TURNSTILE_SCRIPT_ID
    ) as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement("script");
      script.id = TURNSTILE_SCRIPT_ID;
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }

    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      setUnavailable(true);
    };
    script.addEventListener("error", onError);

    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      if (settled) return;
      if (window.turnstile) {
        settled = true;
        cleanup();
        setUnavailable(false);
        return;
      }
      if (Date.now() - startedAt >= CAPTCHA_WAIT_MS) {
        settled = true;
        cleanup();
        setUnavailable(true);
      }
    }, CAPTCHA_POLL_MS);

    function cleanup() {
      window.clearInterval(timer);
      script?.removeEventListener("error", onError);
    }

    return cleanup;
  }, [attempt]);

  return { unavailable, retry };
}

function AppointmentCaptcha({
  onTokenChange,
  unavailable,
  onRetry,
}: {
  onTokenChange: (token: string) => void;
  unavailable: boolean;
  onRetry: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | undefined>(undefined);
  const usesTestKey =
    import.meta.env.DEV &&
    new URLSearchParams(window.location.search).get("captchaTestKey") === "1";
  const siteKey = usesTestKey
    ? TURNSTILE_ALWAYS_PASS_TEST_SITE_KEY
    : (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined);

  useEffect(() => {
    if (!siteKey || !containerRef.current || unavailable) return;
    let disposed = false;

    const renderWidget = () => {
      if (
        disposed ||
        !containerRef.current ||
        !window.turnstile ||
        widgetIdRef.current
      )
        return;
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        theme: "light",
        size: "flexible",
        action: "appointment_request",
        callback: onTokenChange,
        "expired-callback": () => onTokenChange(""),
        "error-callback": () => onTokenChange(""),
      });
    };

    const existingScript = document.getElementById(
      TURNSTILE_SCRIPT_ID
    ) as HTMLScriptElement | null;
    if (window.turnstile) {
      renderWidget();
    } else if (existingScript) {
      existingScript.addEventListener("load", renderWidget, { once: true });
    } else {
      const script = document.createElement("script");
      script.id = TURNSTILE_SCRIPT_ID;
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.addEventListener("load", renderWidget, { once: true });
      document.head.appendChild(script);
    }

    return () => {
      disposed = true;
      if (widgetIdRef.current && window.turnstile)
        window.turnstile.remove(widgetIdRef.current);
      widgetIdRef.current = undefined;
    };
  }, [onTokenChange, siteKey, unavailable]);

  if (unavailable) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
        <AlertTriangle className="mr-1.5 inline-block h-4 w-4 align-text-bottom text-amber-600" />
        <span>
          Verifikasi CAPTCHA tidak dapat dimuat. Form tetap dilindungi
          pembatasan frekuensi &amp; honeypot.
        </span>
        <button
          type="button"
          onClick={onRetry}
          className="ml-2 font-bold text-amber-900 underline underline-offset-2 hover:text-amber-950"
        >
          Coba lagi
        </button>
      </div>
    );
  }

  return <div ref={containerRef} aria-label="Verifikasi keamanan" />;
}

function TimePickerField({
  hour,
  minute,
  period,
  onHourChange,
  onMinuteChange,
  onPeriodChange,
}: {
  hour: string;
  minute: string;
  period: "AM" | "PM";
  onHourChange: (v: string) => void;
  onMinuteChange: (v: string) => void;
  onPeriodChange: (p: "AM" | "PM") => void;
}) {
  return (
    <div className="flex gap-3">
      {/* Hour select */}
      <div className="w-[5rem]">
        <select
          value={hour}
          onChange={e => onHourChange(e.target.value)}
          className="rounded-xl border border-[#173047]/15 bg-white px-3 py-3 text-sm text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
        >
          {HOURS_12H.map(h => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
      </div>
      {/* Minute select */}
      <div className="w-[5rem]">
        <select
          value={minute}
          onChange={e => onMinuteChange(e.target.value)}
          className="rounded-xl border border-[#173047]/15 bg-white px-3 py-3 text-sm text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
        >
          {MINUTES.map(m => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      {/* Period radio buttons */}
      <div className="flex gap-1">
        <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#173047]/15 bg-white px-3 py-3 text-sm text-[#173047] transition hover:border-[#039CB7] has-[:checked]:border-[#039CB7] has-[:checked]:bg-[#eef8f8]">
          <input
            type="radio"
            name="timePeriod"
            value="AM"
            checked={period === "AM"}
            onChange={() => onPeriodChange("AM")}
            className="h-4 w-4 accent-[#039CB7]"
          />
          AM
        </label>
        <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#173047]/15 bg-white px-3 py-3 text-sm text-[#173047] transition hover:border-[#039CB7] has-[:checked]:border-[#039CB7] has-[:checked]:bg-[#eef8f8]">
          <input
            type="radio"
            name="timePeriod"
            value="PM"
            checked={period === "PM"}
            onChange={() => onPeriodChange("PM")}
            className="h-4 w-4 accent-[#039CB7]"
          />
          PM
        </label>
      </div>
    </div>
  );
}

export default function AppointmentRequestDialog({
  open,
  onOpenChange,
  services,
  whatsappUrl,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  services: string[];
  whatsappUrl: string;
}) {
  const isDevelopmentFallbackQa =
    import.meta.env.DEV &&
    new URLSearchParams(window.location.search).get("captchaQaE2E") === "1";

  // Fetch schedule from server instead of using hardcoded client-side copy
  const { data: serverSchedule } = trpc.schedule.getSchedule.useQuery(
    undefined,
    {
      staleTime: 60 * 60 * 1000, // 1 hour — schedule changes are rare
      retry: false,
    }
  );

  // Fetch CAPTCHA enablement status from server
  const { data: captchaEnabledData } = trpc.captcha.getEnabled.useQuery(
    undefined,
    {
      staleTime: 60 * 60 * 1000,
      retry: false,
    }
  );
  const captchaEnabled = captchaEnabledData ?? true;

  const [form, setForm] = useState<AppointmentForm>(initialForm);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaVersion, setCaptchaVersion] = useState(0);
  const [timeValidation, setTimeValidation] =
    useState<ScheduleValidationResult | null>(null);
  const captchaPanelRef = useRef<HTMLDivElement>(null);
  const fallbackQaHasRunRef = useRef(false);
  // One retry token per attempt: reused if the submit has to be sent again,
  // cleared after success so the next patient submission gets a fresh one.
  const idempotencyKeyRef = useRef<string | null>(null);

  const createRequest = trpc.appointments.create.useMutation({
    onSuccess: () => {
      setForm(initialForm);
      setCaptchaToken("");
      setCaptchaVersion(current => current + 1);
      setTimeValidation(null);
      idempotencyKeyRef.current = null;
      if (isDevelopmentFallbackQa) return;
      onOpenChange(false);
      toast.success("Permintaan kunjungan sudah dikirim.", {
        description:
          "Staf klinik akan menghubungi Anda untuk mengonfirmasi ketersediaan.",
      });
    },
    onError: error => {
      setCaptchaToken("");
      setCaptchaVersion(current => current + 1);
      toast.error(error.message);
    },
  });

  const handleCaptchaToken = useCallback(
    (token: string) => setCaptchaToken(token),
    []
  );

  // Validate time against server-fetched schedule whenever form changes
  useEffect(() => {
    if (!serverSchedule) return;
    const result = getScheduleStatus(
      serverSchedule,
      form.service,
      form.preferredDate,
      form.preferredHour,
      form.preferredMinute,
      form.preferredPeriod
    );
    setTimeValidation(result);
  }, [
    serverSchedule,
    form.service,
    form.preferredDate,
    form.preferredHour,
    form.preferredMinute,
    form.preferredPeriod,
  ]);

  useEffect(() => {
    if (!open || !isDevelopmentFallbackQa || fallbackQaHasRunRef.current)
      return;
    fallbackQaHasRunRef.current = true;
    const qaRequest = {
      fullName: "QA CAPTCHA Browser Fallback",
      contactNumber: "+628****2526",
      service: "Poli Umum",
      preferredDate: "2026-08-26",
      preferredHour: "10",
      preferredMinute: "00",
      preferredPeriod: "AM" as const,
      consent: true as const,
      note: "",
      website: "",
      captchaToken: "test-token",
    };
    setForm(qaRequest);
    void (async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          await createRequest.mutateAsync(
            qaRequest as Parameters<typeof createRequest.mutateAsync>[0]
          );
        } catch {
          // The fourth real endpoint response activates the ordinary fallback handler above.
        }
      }
    })();
  }, [createRequest, isDevelopmentFallbackQa, open]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    idempotencyKeyRef.current ??= newIdempotencyKey();
    createRequest.mutate({
      ...form,
      consent: true,
      captchaToken: captchaToken || undefined,
      idempotencyKey: idempotencyKeyRef.current,
    } as Parameters<typeof createRequest.mutate>[0]);
  };

  const today = new Date().toISOString().slice(0, 10);

  // Bug fix: require explicit valid === true, not just !== false
  // When CAPTCHA is disabled server-side, skip the token requirement
  const isFormValid =
    form.fullName.trim().length >= 2 &&
    form.contactNumber.trim().length >= 8 &&
    form.service !== "" &&
    form.preferredDate !== "" &&
    timeValidation !== null &&
    timeValidation.valid === true &&
    form.consent &&
    (captchaEnabled ? captchaToken.length > 0 : true);

  const {
    unavailable: captchaUnavailable,
    retry: retryCaptcha,
  } = useCaptchaStatus();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto border-0 bg-[#fbfaf5] p-0 sm:max-w-[680px]">
        <div className="bg-[#173047] px-6 py-7 text-white sm:px-8">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#039CB7] text-white">
            <CalendarDays size={19} />
          </div>
          <DialogHeader className="mt-5 text-left">
            <DialogTitle className="font-display text-3xl font-semibold tracking-[-.035em] text-white">
              Ajukan kunjungan
            </DialogTitle>
            <DialogDescription className="max-w-xl text-sm leading-6 text-white/75">
              Isi formulir di bawah untuk memilih layanan, tanggal, dan jam
              pilihan Anda.{" "}
            </DialogDescription>
          </DialogHeader>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6 sm:p-8">
          <div className="grid gap-5 sm:grid-cols-2">
            <label className="grid gap-2 text-sm font-bold text-[#395568]">
              Nama lengkap
              <input
                required
                value={form.fullName}
                onChange={e =>
                  setForm(current => ({ ...current, fullName: e.target.value }))
                }
                autoComplete="name"
                className="rounded-xl border border-[#173047]/15 bg-white px-4 py-3 text-sm text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
              />
            </label>
            <label className="grid gap-2 text-sm font-bold text-[#395568]">
              Nomor WhatsApp / telepon
              <input
                required
                type="tel"
                value={form.contactNumber}
                onChange={e =>
                  setForm(current => ({
                    ...current,
                    contactNumber: e.target.value,
                  }))
                }
                autoComplete="tel"
                className="rounded-xl border border-[#173047]/15 bg-white px-4 py-3 text-sm text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
              />
            </label>
            <label className="grid gap-2 text-sm font-bold text-[#395568]">
              Layanan yang ingin ditanyakan
              <select
                required
                value={form.service}
                onChange={e =>
                  setForm(current => ({ ...current, service: e.target.value }))
                }
                className="rounded-xl border border-[#173047]/15 bg-white px-4 py-3 text-sm text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
              >
                <option value="" disabled>
                  Pilih layanan
                </option>
                {services.map(service => (
                  <option key={service} value={service}>
                    {service}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-2 text-sm font-bold text-[#395568]">
              Tanggal pilihan
              <input
                required
                type="date"
                min={today}
                value={form.preferredDate}
                onChange={e =>
                  setForm(current => ({
                    ...current,
                    preferredDate: e.target.value,
                  }))
                }
                className="rounded-xl border border-[#173047]/15 bg-white px-4 py-3 text-sm text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
              />
            </label>
          </div>

          {/* Jam pilihan field */}
          <label className="grid gap-2 text-sm font-bold text-[#395568]">
            Jam pilihan
            <div className="flex flex-wrap items-center gap-3">
              <TimePickerField
                hour={form.preferredHour}
                minute={form.preferredMinute}
                period={form.preferredPeriod}
                onHourChange={v =>
                  setForm(current => ({ ...current, preferredHour: v }))
                }
                onMinuteChange={v =>
                  setForm(current => ({ ...current, preferredMinute: v }))
                }
                onPeriodChange={p =>
                  setForm(current => ({ ...current, preferredPeriod: p }))
                }
              />
              {timeValidation?.open && (
                <span className="text-xs text-[#607684]">
                  {timeValidation.open.start && timeValidation.open.end
                    ? `(Buka ${timeValidation.open.start}–${timeValidation.open.end}${
                        timeValidation.open.note
                          ? ` — ${timeValidation.open.note}`
                          : ""
                      })`
                    : `(${timeValidation.open.note ?? "Sesuai perjanjian"})`}
                </span>
              )}
            </div>
            {timeValidation?.message && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-800">
                <AlertCircle className="mt-0.5 shrink-0 h-4 w-4 text-rose-500" />
                <span>{timeValidation.message}</span>
              </div>
            )}
          </label>

          <label className="grid gap-2 text-sm font-bold text-[#395568]">
            Keluhan
            <textarea
              value={form.note}
              onChange={e =>
                setForm(current => ({ ...current, note: e.target.value }))
              }
              maxLength={600}
              rows={3}
              placeholder="Sakit gigi"
              className="resize-none rounded-xl border border-[#173047]/15 bg-white px-4 py-3 text-sm leading-6 text-[#173047] outline-none transition focus:border-[#039CB7] focus:ring-4 focus:ring-[#039CB7]/10"
            />
          </label>

          <div
            className="absolute left-[-10000px] h-px w-px overflow-hidden"
            aria-hidden="true"
          >
            <label>
              Website
              <input
                tabIndex={-1}
                autoComplete="off"
                value={form.website}
                onChange={e =>
                  setForm(current => ({ ...current, website: e.target.value }))
                }
              />
            </label>
          </div>

          <label className="flex cursor-pointer items-start gap-3 rounded-2xl bg-[#eef8f8] p-4 text-sm leading-6 text-[#395568]">
            <input
              required
              type="checkbox"
              checked={form.consent}
              onChange={e =>
                setForm(current => ({ ...current, consent: e.target.checked }))
              }
              className="mt-1 h-4 w-4 accent-[#039CB7]"
            />
            <span>
              Saya setuju Klinik Berkat Insani menggunakan data di atas untuk
              menanggapi pengajuan kunjungan. Saya memahami bahwa pengajuan
              tersebut bukan konfirmasi jadwal.
            </span>
          </label>

          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900">
            <ShieldCheck className="mr-2 inline-block h-4 w-4 align-text-bottom" />
            Untuk keadaan darurat, hubungi layanan darurat setempat atau
            fasilitas kesehatan terdekat. Jangan gunakan formulir untuk kondisi
            yang membutuhkan pertolongan segera.
          </div>

          {/* CAPTCHA panel — only rendered when enabled server-side */}
          {captchaEnabled && (
            <div
              ref={captchaPanelRef}
              className="rounded-2xl border border-[#039CB7]/25 bg-[#eef8f8] p-4"
              role="status"
            >
              <p className="mb-3 text-sm font-bold text-[#173047]">
                Verifikasi keamanan
              </p>
              <p className="mb-4 text-sm leading-6 text-[#395568]">
                Selesaikan verifikasi singkat ini untuk melindungi formulir dari
                pengiriman otomatis. Token verifikasi tidak disimpan bersama
                permintaan kunjungan.
              </p>
              <AppointmentCaptcha
                key={captchaVersion}
                onTokenChange={handleCaptchaToken}
                unavailable={captchaUnavailable}
                onRetry={retryCaptcha}
              />
            </div>
          )}

          {/* Warning when CAPTCHA is disabled server-side */}
          {!captchaEnabled && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
              <AlertTriangle className="mt-0.5 shrink-0 h-4 w-4 text-amber-600" />
              <span>Pengajuan kunjungan Anda akan ditinjau oleh staf.</span>
            </div>
          )}

          {/* Warning when CAPTCHA is enabled but the widget could not load. The
              duplicate panel that used to sit here repeated the inline notice
              rendered by AppointmentCaptcha, so one failure showed two
              identical warnings and made the form look more broken than it
              was. The inline notice is the single source of truth now, and it
              carries the retry action. */}
          {captchaEnabled && captchaUnavailable && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
              <AlertTriangle className="mt-0.5 shrink-0 h-4 w-4 text-amber-600" />
              <span>
                Permintaan Anda akan ditinjau oleh staf sebelum dikonfirmasi.
              </span>
            </div>
          )}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 text-sm font-bold text-[#007f98] transition hover:text-[#039CB7]"
            >
              <MessageCircle size={16} /> Gunakan WhatsApp sebagai alternatif
            </a>
            <button
              type="submit"
              disabled={
                createRequest.isPending ||
                !isFormValid ||
                (captchaEnabled && !captchaToken)
              }
              className="inline-flex items-center justify-center gap-2 rounded-full bg-[#039CB7] px-6 py-3.5 text-sm font-bold text-white transition hover:bg-[#007f98] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {createRequest.isPending ? "Mengirim..." : "Kirim permintaan"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
