import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  MessageCircle,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { trpc } from "@/lib/trpc";

type ChatMessage = { role: "user" | "bot"; text: string };

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBook: () => void;
  whatsappUrl: string;
};

function greeting(hour: number): string {
  if (hour < 11) return "Selamat pagi";
  if (hour < 15) return "Selamat siang";
  if (hour < 19) return "Selamat sore";
  return "Selamat malam";
}

export default function AssistantDialog({
  open,
  onOpenChange,
  onBook,
  whatsappUrl,
}: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const snapshot = trpc.assistant.snapshot.useQuery(undefined, {
    enabled: open,
    staleTime: 60_000,
  });

  const ask = trpc.assistant.ask.useMutation({
    onSuccess: data => {
      setMessages(prev => [...prev, { role: "bot", text: data.answer }]);
    },
    onError: error => {
      setMessages(prev => [
        ...prev,
        {
          role: "bot",
          text:
            error.data?.code === "TOO_MANY_REQUESTS"
              ? "Terlalu banyak pertanyaan. Coba lagi sebentar lagi."
              : "Maaf, asisten sedang tidak bisa menjawab. Silakan hubungi WhatsApp klinik.",
        },
      ]);
    },
  });

  // Server returns a snapshot of open poli; fix the label when hours are absent
  useEffect(() => {
    if (!open || !snapshot.data || messages.length > 0) return;
    const { dayName, time, open: openNow } = snapshot.data;
    const hour = Number(time.slice(0, 2));
    const list =
      openNow.length > 0
        ? `Yang buka: ${openNow
            .map(item =>
              item.start && item.end
                ? `${item.poli} (${item.start.replace(":", ".")}–${item.end.replace(":", ".")})`
                : `${item.poli} (sesuai perjanjian)`
            )
            .join(", ")}.`
        : "Saat ini tidak ada poli yang buka.";
    setMessages([
      {
        role: "bot",
        text: `${greeting(hour)}, hari ${dayName} pukul ${time} WITA. ${list} Tanya jadwal, atau pilih pertanyaan cepat di bawah.`,
      },
    ]);
  }, [open, snapshot.data, messages.length]);

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, open, ask.isPending]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  function send(question: string) {
    const text = question.trim();
    if (!text || ask.isPending) return;
    setMessages(prev => [...prev, { role: "user", text }]);
    setDraft("");
    ask.mutate({ question: text });
  }

  if (!open) return null;

  return (
    <section
      aria-label="Asisten jadwal SIPOLI"
      className="fixed bottom-24 right-4 z-50 flex max-h-[calc(100dvh-7rem)] w-[calc(100vw-2rem)] max-w-[390px] flex-col overflow-hidden rounded-2xl border border-black/10 bg-white shadow-[0_24px_60px_rgba(11,47,54,.28)] sm:right-5"
    >
      <header className="flex items-center gap-3 bg-[#039CB7] px-4 py-3 text-white">
        <span className="grid h-9 w-9 place-items-center rounded-full bg-white/15">
          <Sparkles size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Asisten Jadwal</p>
          <p className="truncate text-[11px] text-white/75">
            Tanpa saran medis
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          aria-label="Tutup asisten"
          className="grid h-8 w-8 place-items-center rounded-full hover:bg-white/15"
        >
          <X size={16} />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {messages.map((message, index) => (
          <div
            key={`${message.role}-${index}`}
            className={
              message.role === "user"
                ? "ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-[#039CB7] px-3.5 py-2.5 text-sm leading-6 text-white"
                : "mr-auto max-w-[90%] rounded-2xl rounded-bl-md bg-[#F2F7F8] px-3.5 py-2.5 text-sm leading-6 text-[#16323A]"
            }
          >
            {message.text}
          </div>
        ))}
        {ask.isPending && (
          <div className="mr-auto flex items-center gap-1.5 rounded-2xl bg-[#F2F7F8] px-3.5 py-3">
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#039CB7]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#039CB7] [animation-delay:120ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#039CB7] [animation-delay:240ms]" />
          </div>
        )}
        {messages.length <= 1 && snapshot.data && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {snapshot.data.faq.map(question => (
              <button
                key={question}
                type="button"
                onClick={() => send(question)}
                className="rounded-full border border-[#039CB7]/25 bg-white px-2.5 py-1 text-[11px] font-medium text-[#03788C] hover:bg-[#E8F6F8]"
              >
                {question}
              </button>
            ))}
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={event => {
          event.preventDefault();
          send(draft);
        }}
        className="border-t border-black/5 px-3 py-3"
      >
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            value={draft}
            onChange={event => setDraft(event.target.value)}
            maxLength={500}
            placeholder="Tanya jadwal, mis. gigi buka Sabtu?"
            aria-label="Pertanyaan jadwal"
            className="min-w-0 flex-1 rounded-full border border-black/10 px-3.5 py-2.5 text-sm outline-none focus:border-[#039CB7]"
          />
          <button
            type="submit"
            disabled={!draft.trim() || ask.isPending}
            aria-label="Kirim pertanyaan"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#039CB7] text-white disabled:opacity-40"
          >
            <Send size={16} />
          </button>
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onOpenChange(false);
              onBook();
            }}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#03788C] hover:underline"
          >
            <CalendarDays size={12} /> Buat janji temu
          </button>
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#03788C] hover:underline"
          >
            <MessageCircle size={12} /> WhatsApp klinik
          </a>
        </div>
        <p className="mt-2 flex items-start gap-1 text-[10px] leading-4 text-[#5B7178]">
          <AlertTriangle size={11} className="mt-0.5 shrink-0" />
          Hanya jadwal praktik, keadaan darurat hubungi IGD terdekat atau telepon 119.
        </p>
      </form>
    </section>
  );
}