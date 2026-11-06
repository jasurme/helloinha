"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowDown, ArrowUp, BookOpen, Check, ChevronDown, Copy, Info, LoaderCircle, MessageSquare, PanelLeftClose, PanelLeftOpen, Plus, RotateCcw, Square, Trash2, X } from "lucide-react";

type Source = { id: string; title: string; url: string; publishedAt: string };
type Message = { id: string; role: "user" | "assistant"; content: string; createdAt: string; sources?: Source[]; incomplete?: boolean };
type SessionSummary = { id: string; title: string; createdAt: string; updatedAt: string; expiresAt: string };
type Session = SessionSummary & { messages: Message[] };
type Activity = { message: string; round?: number; files?: Source[] };
type StreamEvent = { type: string; sessionId?: string; expiresAt?: string; message?: string; text?: string; sources?: Source[]; round?: number; files?: Source[] };


function Mark({ className = "" }: { className?: string }) {
  return <svg className={className} width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M8 8v16M24 8v16M8 16h16" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/><path d="m14 5 2-2 2 2M14 27l2 2 2-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>;
}

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data as T;
}

export default function ChatApp() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobile, setMobile] = useState(false);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingSession, setLoadingSession] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [activityOpen, setActivityOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [showScrollDown, setShowScrollDown] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const controller = useRef<AbortController | null>(null);
  const sessionLoad = useRef<AbortController | null>(null);
  const followScroll = useRef(true);
  const lastPrompt = useRef("");
  const currentSessionId = useRef<string | null>(null);
  const busyRef = useRef(false);
  const expireAtRef = useRef<string | null>(null);

  const refreshSessions = useCallback(async () => {
    const data = await api<{ sessions: SessionSummary[] }>("/api/sessions");
    setSessions(data.sessions.filter((s) => new Date(s.expiresAt).getTime() > Date.now()));
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => { setMobile(media.matches); setSidebarOpen(!media.matches); };
    update();
    media.addEventListener("change", update);
    void refreshSessions()
      .catch(() => setError("We couldn’t connect just yet. Please refresh the page and try again."))
      .finally(() => setInitialLoading(false));
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => { media.removeEventListener("change", update); clearInterval(timer); controller.current?.abort(); sessionLoad.current?.abort(); };
  }, [refreshSessions]);

  useEffect(() => {
    currentSessionId.current = sessionId;
    expireAtRef.current = expiresAt;
  }, [sessionId, expiresAt]);

  useEffect(() => {
    setSessions((existing) => existing.filter((s) => new Date(s.expiresAt).getTime() > now));
    if (expiresAt && new Date(expiresAt).getTime() <= now) {
      controller.current?.abort();
      setSessionId(null); setExpiresAt(null); setMessages([]); setActivities([]);
      setNotice("Your 24-hour chat has expired. Start a fresh conversation whenever you’re ready.");
    }
  }, [now, expiresAt]);

  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, new Date(expiresAt).getTime() - Date.now()) + 10);
    return () => clearTimeout(timer);
  }, [expiresAt]);

  useEffect(() => {
    if (textarea.current) {
      textarea.current.style.height = "auto";
      textarea.current.style.height = `${Math.min(textarea.current.scrollHeight, 160)}px`;
    }
  }, [draft]);

  useEffect(() => {
    if (followScroll.current && scrollArea.current) scrollArea.current.scrollTop = scrollArea.current.scrollHeight;
  }, [messages, activities, busy]);

  useEffect(() => {
    if (!(mobile && sidebarOpen)) return;
    const container = sidebar.current;
    const previous = document.activeElement as HTMLElement | null;
    const getFocusable = () => Array.from(container?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input, textarea, [tabindex="0"]') || []);
    getFocusable()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSidebarOpen(false);
      if (event.key === "Tab") {
        const items = getFocusable(); const first = items[0]; const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previous?.focus(); };
  }, [mobile, sidebarOpen]);

  const newChat = () => {
    controller.current?.abort(); sessionLoad.current?.abort();
    currentSessionId.current = null; expireAtRef.current = null;
    setSessionId(null); setExpiresAt(null); setMessages([]); setActivities([]); setDraft(""); setError(null); setNotice(null); setLoadingSession(false);
    if (mobile) setSidebarOpen(false);
    textarea.current?.focus();
  };

  const selectSession = async (id: string) => {
    if (id === sessionId || busy) return;
    sessionLoad.current?.abort();
    const request = new AbortController(); sessionLoad.current = request;
    setLoadingSession(true); setError(null); setNotice(null); setActivities([]);
    if (mobile) setSidebarOpen(false);
    try {
      const { session } = await api<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`, { signal: request.signal });
      if (request.signal.aborted) return;
      currentSessionId.current = session.id; expireAtRef.current = session.expiresAt;
      setNow(Date.now()); setSessionId(session.id); setExpiresAt(session.expiresAt); setMessages(session.messages); setDraft("");
      followScroll.current = true;
    } catch (cause) {
      if (!(cause instanceof Error && cause.name === "AbortError")) { setError(cause instanceof Error ? cause.message : "We couldn’t open that chat."); void refreshSessions().catch(() => {}); }
    } finally { if (!request.signal.aborted) setLoadingSession(false); }
  };

  const deleteSession = async (id: string) => {
    if (busy && id === sessionId) return;
    try {
      await api(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
      setSessions((list) => list.filter((s) => s.id !== id));
      if (id === sessionId) newChat();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "We couldn’t delete that chat."); }
  };

  const send = async (prompt = draft) => {
    const text = prompt.trim();
    if (!text || busyRef.current || loadingSession || initialLoading) return;
    if (text.length > 4000) { setError("Please keep your message under 4,000 characters."); return; }
    busyRef.current = true;
    const request = new AbortController(); controller.current = request;
    const userId = crypto.randomUUID(); const assistantId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const previousMessages = messages;
    setMessages((items) => [...items, { id: userId, role: "user", content: text, createdAt: startedAt }, { id: assistantId, role: "assistant", content: "", createdAt: startedAt }]);
    setDraft(""); setError(null); setNotice(null); setActivities([]); setActivityOpen(false); setBusy(true);
    lastPrompt.current = text; followScroll.current = true;
    let gotText = false; let completed = false; let serverAccepted = false;
    const updateAnswer = (fn: (message: Message) => Message) => setMessages((items) => items.map((item) => item.id === assistantId ? fn(item) : item));
    try {
      const response = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: text, ...(currentSessionId.current ? { sessionId: currentSessionId.current } : {}) }), signal: request.signal });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "We couldn’t send your message. Please try again.");
      }
      if (!response.body) throw new Error("The connection closed before a response arrived. Please try again.");
      serverAccepted = true;
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      const handleEvent = (block: string) => {
        if (request.signal.aborted || controller.current !== request) return;
        const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        if (!data || data === "[DONE]") return;
        const event = JSON.parse(data) as StreamEvent;
        if ((event.type === "session" || event.type === "done") && event.sessionId) {
          setNow(Date.now());
          currentSessionId.current = event.sessionId; setSessionId(event.sessionId);
          if (event.expiresAt) { expireAtRef.current = event.expiresAt; setExpiresAt(event.expiresAt); }
        }
        if (event.type === "status" && event.message) setActivities((list) => [...list, { message: event.message!, round: event.round, files: event.files }]);
        if (event.type === "delta" && event.text) { gotText = true; updateAnswer((item) => ({ ...item, content: item.content + event.text })); }
        if (event.type === "sources") updateAnswer((item) => ({ ...item, sources: event.sources || [] }));
        if (event.type === "done") completed = true;
        if (event.type === "error") throw new Error(event.message || "Something interrupted the response. Please try again.");
      };
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, "\n");
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) !== -1) { handleEvent(buffer.slice(0, boundary)); buffer = buffer.slice(boundary + 2); }
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleEvent(buffer);
      if (!completed) throw new Error("The connection was interrupted. You can try your question again.");
    } catch (cause) {
      if (request.signal.aborted || (cause instanceof Error && cause.name === "AbortError")) {
        if (currentSessionId.current && expireAtRef.current && new Date(expireAtRef.current).getTime() > Date.now()) {
          setNotice("Response stopped.");
          updateAnswer((item) => ({ ...item, incomplete: true }));
        }
      } else {
        request.abort();
        setError(cause instanceof Error ? cause.message : "Something went wrong. Please try again.");
        if (!serverAccepted) { setMessages(previousMessages); setDraft(text); }
        else updateAnswer((item) => ({ ...item, incomplete: true }));
      }
      if (!gotText) setMessages((items) => items.filter((item) => item.id !== assistantId));
    } finally {
      if (controller.current === request) { controller.current = null; busyRef.current = false; setBusy(false); }
      void refreshSessions().catch(() => {});
      textarea.current?.focus();
    }
  };

  const copy = async (message: Message) => {
    try { await navigator.clipboard.writeText(message.content); setCopiedId(message.id); setTimeout(() => setCopiedId(null), 2000); }
    catch { setNotice("Copy isn’t available in this browser. You can select the response text instead."); }
  };

  const hasMessages = messages.length > 0;
  const currentActivity = activities[activities.length - 1];

  return <div className={`app-shell ${sidebarOpen ? "sidebar-expanded" : "sidebar-collapsed"}`}>
    {mobile && sidebarOpen && <button className="sidebar-backdrop" aria-label="Close chat history" onClick={() => setSidebarOpen(false)} />}
    <aside id="chat-sidebar" ref={sidebar} className="sidebar" aria-label="Chat history" {...(mobile && sidebarOpen ? { role: "dialog", "aria-modal": true } : {})} inert={!sidebarOpen}>
      <div className="sidebar-top">
        <a className="wordmark" href="/" onClick={(e) => { e.preventDefault(); newChat(); }} aria-label="HelloInha home"><span className="brand-icon"><Mark /></span><span>hello<span className="wordmark-inha">inha</span><span className="brand-period">.</span></span></a>
        <button className="icon-button collapse-button" onClick={() => setSidebarOpen(false)} aria-label="Collapse chat history" title="Collapse sidebar"><PanelLeftClose size={18} /></button>
      </div>
      <button className="new-chat" onClick={newChat} disabled={busy}><Plus size={18}/><span>New chat</span><span className="new-chat-hint">↗</span></button>
      <div className="recents-heading"><span>Recents</span><span className="recents-count">{sessions.length > 0 ? sessions.length : ""}</span></div>
      <div className="session-list">
        {initialLoading ? <div className="history-loading"><span/><span/><span/></div> : sessions.length ? sessions.map((session) => <div className={`session-row ${session.id === sessionId ? "active" : ""}`} key={session.id}>
          <button className="session-select" onClick={() => void selectSession(session.id)} disabled={busy || loadingSession} aria-current={session.id === sessionId ? "page" : undefined} title={session.title}><MessageSquare size={15}/><span>{session.title || "New conversation"}</span></button>
          <button className="session-delete" aria-label={`Delete chat: ${session.title}`} title="Delete chat" onClick={() => void deleteSession(session.id)} disabled={busy && session.id === sessionId}><Trash2 size={14}/></button>
        </div>) : null}
      </div>
      <div className="sidebar-bottom">
        <p className="retention-note"><strong>Chats disappear after 24 hours.</strong></p>
      </div>
    </aside>

    <main className="main-panel" inert={mobile && sidebarOpen}>
      <header className="topbar">
        <div className="topbar-left">{!sidebarOpen && <button ref={sidebarToggle} className="icon-button" onClick={() => setSidebarOpen(true)} aria-label="Open chat history" aria-expanded={sidebarOpen} aria-controls="chat-sidebar"><PanelLeftOpen size={20}/></button>}<span className="topbar-name">HelloInha</span><span className="topbar-divider"/><span className="topbar-caption">A little guidance goes a long way.</span></div>
      </header>

      <div ref={scrollArea} className="conversation-scroll" onScroll={() => { const el = scrollArea.current; if (el) { const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140; followScroll.current = atBottom; setShowScrollDown(!atBottom); } }}>
        {loadingSession ? <div className="session-loading"><LoaderCircle className="spin" size={22}/><span>Opening your conversation…</span></div> : !hasMessages ? null : <section className="messages" aria-label="Conversation">{messages.map((message, index) => <article key={message.id} className={`message message-${message.role}`}>
          {message.role === "assistant" && <div className="assistant-identity"><span className="assistant-mark"><Mark/></span><strong>HelloInha</strong>{busy && index === messages.length - 1 && <span className="answer-live">Helping you find your way</span>}</div>}
          {message.role === "user" ? <div className="user-bubble">{message.content}</div> : <>
            {busy && index === messages.length - 1 && <div className="activity-panel"><button className="activity-summary" onClick={() => setActivityOpen(!activityOpen)} aria-expanded={activityOpen}><LoaderCircle size={14} className="spin"/><span>{currentActivity?.message || "Getting your question ready…"}</span>{activities.length > 1 && <ChevronDown size={14} className={activityOpen ? "rotated" : ""}/>}</button>{activityOpen && <ol className="activity-list">{activities.map((activity, i) => <li key={`${i}-${activity.message}`}><Check size={12}/><div>{activity.message}{activity.files?.length ? <span>{activity.files.map((file) => file.title).join(" · ")}</span> : null}</div></li>)}</ol>}</div>}
            {message.content && <div className="markdown"><ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={{ a: ({ children, ...props }) => <a {...props} target="_blank" rel="noreferrer">{children}</a>, img: ({ alt }) => <span>{alt}</span>, table: ({ children, ...props }) => <div className="table-scroll"><table {...props}>{children}</table></div> }}>{message.content}</ReactMarkdown></div>}
            {message.incomplete && <p className="incomplete-note">This response was interrupted.</p>}
            {message.content && !(busy && index === messages.length - 1) && <div className="answer-actions"><button className="icon-button" onClick={() => void copy(message)} title={copiedId === message.id ? "Copied" : "Copy response"} aria-label={copiedId === message.id ? "Response copied" : "Copy response"}>{copiedId === message.id ? <Check size={15}/> : <Copy size={15}/>}</button>{message.sources?.length ? <span><BookOpen size={12}/>{message.sources.length} notice{message.sources.length === 1 ? "" : "s"} consulted</span> : null}</div>}
          </>}
        </article>)}</section>}
      </div>

      <div className={`composer-region ${hasMessages ? "thread-composer" : ""}`}>
        {hasMessages && showScrollDown && <button className="scroll-bottom icon-button" onClick={() => { scrollArea.current?.scrollTo({ top: scrollArea.current.scrollHeight, behavior: "smooth" }); followScroll.current = true; }} aria-label="Scroll to latest message"><ArrowDown size={18}/></button>}
        <div className="composer-inner">
          {error && <div className="feedback-banner error-banner" role="alert"><Info size={16}/><span>{error}</span>{lastPrompt.current && !busy && <button onClick={() => void send(lastPrompt.current)}><RotateCcw size={13}/>Retry</button>}<button className="banner-dismiss" aria-label="Dismiss error" onClick={() => setError(null)}><X size={15}/></button></div>}
          {notice && <div className="feedback-banner notice-banner" role="status"><Info size={15}/><span>{notice}</span><button className="banner-dismiss" aria-label="Dismiss notification" onClick={() => setNotice(null)}><X size={15}/></button></div>}
          <form className={`composer ${busy ? "composer-busy" : ""}`} onSubmit={(event) => { event.preventDefault(); void send(); }}>
            <label htmlFor="chat-message" className="sr-only">Your question for HelloInha</label>
            <textarea ref={textarea} id="chat-message" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={hasMessages ? "Ask a follow-up question…" : "What would you like to know about Inha?"} rows={1} maxLength={4000} disabled={loadingSession} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy) void send(); } }}/>
            <div className="composer-bottom"><div className="composer-right"><span className="enter-hint">{draft.length > 3800 ? `${draft.length}/4000` : "Enter ↵"}</span>{busy ? <button type="button" className="send-button stop-button" aria-label="Stop response" title="Stop response" onClick={() => { setNotice("Response stopped."); controller.current?.abort(); }}><Square size={15} fill="currentColor"/></button> : <button type="submit" className="send-button" disabled={!draft.trim() || initialLoading || loadingSession} aria-label="Send message" title="Send message"><ArrowUp size={20}/></button>}</div></div>
          </form>

        </div>
      </div>
    </main>

    <span className="sr-only" role="status" aria-live="polite">{busy ? currentActivity?.message || "Preparing your response" : copiedId ? "Response copied" : ""}</span>
  </div>;
}
