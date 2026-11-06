"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowDown, ArrowUp, BookOpen, Check, ChevronDown, Copy, Info, LoaderCircle, MessageSquare, PanelLeftClose, PanelLeftOpen, Plus, RotateCcw, Square, Trash2, X } from "lucide-react";
import { BrowserSessionStore, requestHistory, type BrowserMessage as Message, type BrowserSessionSummary as SessionSummary, type BrowserSource as Source } from "@/lib/browser-sessions";

type Activity = { message: string; round?: number; files?: Source[] };
type StreamEvent = { type: string; message?: string; text?: string; sources?: Source[]; round?: number; files?: Source[] };
type ActiveTurn = { view: number; sessionId: string; token: string; controller: AbortController; answer: Message; saveTimer: ReturnType<typeof setTimeout> | null; heartbeat: ReturnType<typeof setInterval> | null };

function Mark({ className = "" }: { className?: string }) {
  return <svg className={className} width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M8 8v16M24 8v16M8 16h16" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/><path d="m14 5 2-2 2 2M14 27l2 2 2-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>;
}

function clearTurnTimers(turn: ActiveTurn) {
  if (turn.saveTimer) clearTimeout(turn.saveTimer);
  if (turn.heartbeat) clearInterval(turn.heartbeat);
  turn.saveTimer = null;
  turn.heartbeat = null;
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
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [activityOpen, setActivityOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const store = useRef<BrowserSessionStore | null>(null);
  const viewVersion = useRef(0);
  const pendingAttempt = useRef<string | null>(null);
  const pendingSelection = useRef<string | null>(null);
  const listVersion = useRef(0);
  const activeTurn = useRef<ActiveTurn | null>(null);
  const followScroll = useRef(true);
  const lastPrompt = useRef("");
  const currentSessionId = useRef<string | null>(null);
  const busyRef = useRef(false);
  const expireAtRef = useRef<string | null>(null);

  const refreshSessions = useCallback(async () => {
    const version = ++listVersion.current;
    const list = await store.current?.list() ?? [];
    if (version === listVersion.current) setSessions(list);
  }, []);

  const stopActive = useCallback((message?: string) => {
    pendingAttempt.current = null;
    const turn = activeTurn.current;
    if (turn) {
      activeTurn.current = null;
      clearTurnTimers(turn);
      turn.controller.abort();
      void store.current?.saveAnswer(turn.sessionId, turn.token, { ...turn.answer, incomplete: true }, true).then((saved) => {
        if (saved && viewVersion.current === turn.view && currentSessionId.current === saved.id && !busyRef.current) setMessages(saved.messages);
        void refreshSessions();
      });
    }
    busyRef.current = false;
    setBusy(false);
    if (message) setNotice(message);
  }, [refreshSessions]);

  const syncSessions = useCallback(async () => {
    const repository = store.current;
    if (!repository) return;
    const view = viewVersion.current;
    const id = currentSessionId.current;
    await refreshSessions();
    if (!id || viewVersion.current !== view || currentSessionId.current !== id) return;
    const current = await repository.get(id);
    if (viewVersion.current !== view || currentSessionId.current !== id) return;
    if (!current) {
      const expired = expireAtRef.current && Date.parse(expireAtRef.current) <= Date.now();
      viewVersion.current++;
      stopActive();
      currentSessionId.current = null; expireAtRef.current = null;
      setSessionId(null); setExpiresAt(null); setMessages([]); setActivities([]); setLoadingSession(false);
      setNotice(expired ? "Your 24-hour chat has expired. Start a fresh conversation whenever you’re ready." : "This chat was deleted in another tab. You can start a new conversation.");
      return;
    }
    const turn = activeTurn.current;
    if (turn) {
      const ownsTurn = await repository.ownsTurn(turn.sessionId, turn.token);
      if (viewVersion.current !== view || currentSessionId.current !== id) return;
      if (activeTurn.current === turn && !ownsTurn) stopActive("This chat changed in another tab. Your response was stopped to keep the history in sync.");
    }
    if (!busyRef.current && viewVersion.current === view) {
      const latest = await repository.get(id);
      if (latest && !busyRef.current && viewVersion.current === view && currentSessionId.current === id) setMessages(latest.messages);
    }
  }, [refreshSessions, stopActive]);

  useEffect(() => {
    store.current ??= new BrowserSessionStore({ storage: () => window.localStorage, locks: navigator.locks, onWarning: setStorageWarning });
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => { setMobile(media.matches); setSidebarOpen(!media.matches); };
    const onStorage = (event: StorageEvent) => { void store.current?.onStorageChange(event.key, event.newValue).then(syncSessions); };
    const onFocus = () => { void syncSessions(); };
    const onVisible = () => { if (document.visibilityState === "visible") void syncSessions(); };
    const onPageHide = () => stopActive();
    update(); void syncSessions().finally(() => setInitialLoading(false));
    media.addEventListener("change", update);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => { void syncSessions(); }, 30_000);
    return () => {
      media.removeEventListener("change", update);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer); viewVersion.current++; stopActive();
    };
  }, [syncSessions, stopActive]);

  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => { void syncSessions(); }, Math.max(0, Date.parse(expiresAt) - Date.now()) + 10);
    return () => clearTimeout(timer);
  }, [expiresAt, syncSessions]);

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
    viewVersion.current++;
    pendingSelection.current = null;
    stopActive();
    currentSessionId.current = null; expireAtRef.current = null; lastPrompt.current = "";
    setSessionId(null); setExpiresAt(null); setMessages([]); setActivities([]); setDraft(""); setError(null); setNotice(null); setLoadingSession(false);
    void refreshSessions();
    if (mobile) setSidebarOpen(false);
    textarea.current?.focus();
  };

  const selectSession = async (id: string) => {
    if (id === sessionId || busyRef.current) return;
    const view = ++viewVersion.current;
    pendingSelection.current = id;
    setLoadingSession(true);
    const session = await store.current?.get(id);
    if (viewVersion.current !== view) return;
    pendingSelection.current = null;
    setLoadingSession(false);
    if (!session) { void syncSessions(); setNotice("This chat has expired or is no longer available."); return; }
    currentSessionId.current = session.id; expireAtRef.current = session.expiresAt;
    lastPrompt.current = "";
    setSessionId(session.id); setExpiresAt(session.expiresAt); setMessages(session.messages); setDraft(""); setError(null); setNotice(null); setActivities([]);
    followScroll.current = true;
    if (mobile) setSidebarOpen(false);
  };

  const deleteSession = async (id: string) => {
    if (pendingSelection.current === id) {
      viewVersion.current++; pendingSelection.current = null; setLoadingSession(false);
    }
    const removal = store.current?.delete(id);
    if (id === currentSessionId.current) newChat();
    await removal;
    if (id === currentSessionId.current) newChat();
    await refreshSessions();
  };

  const send = async (prompt = draft) => {
    const text = prompt.trim(); const repository = store.current;
    if (!text || busyRef.current || loadingSession || initialLoading || !repository) return;
    if (text.length > 4000) { lastPrompt.current = ""; setError("Please keep your message under 4,000 characters."); return; }
    lastPrompt.current = text;
    const token = crypto.randomUUID(); const view = viewVersion.current;
    pendingAttempt.current = token; busyRef.current = true; setBusy(true); setError(null); setNotice(null);
    const isCurrent = () => pendingAttempt.current === token && viewVersion.current === view;
    const startedAt = new Date().toISOString();
    const answer: Message = { id: crypto.randomUUID(), role: "assistant", content: "", createdAt: startedAt, incomplete: true };
    let session;
    let history: ReturnType<typeof requestHistory>;
    try {
      const id = currentSessionId.current;
      session = id ? await repository.get(id) : null;
      if (!isCurrent()) return;
      session ??= await repository.create(text);
      if (!isCurrent()) return;
      const started = await repository.beginTurn(session.id, token, { id: crypto.randomUUID(), role: "user", content: text, createdAt: startedAt }, answer);
      if (!isCurrent()) {
        if (started) await repository.saveAnswer(started.id, token, answer, true);
        void refreshSessions();
        return;
      }
      if (!started) {
        pendingAttempt.current = null; busyRef.current = false; setBusy(false);
        void syncSessions(); setNotice("This chat expired. Please send your question in a new chat."); return;
      }
      session = started;
      history = requestHistory(started.messages.slice(0, -2));
    } catch (cause) {
      if (isCurrent()) {
        pendingAttempt.current = null; busyRef.current = false; setBusy(false);
        setError(cause instanceof Error ? cause.message : "We couldn’t start this chat.");
        void refreshSessions();
      }
      return;
    }
    const turn: ActiveTurn = { view, sessionId: session.id, token, controller: new AbortController(), answer, saveTimer: null, heartbeat: null };
    activeTurn.current = turn;
    currentSessionId.current = session.id; expireAtRef.current = session.expiresAt;
    setSessionId(session.id); setExpiresAt(session.expiresAt); setMessages(session.messages);
    setDraft(""); setError(null); setNotice(null); setActivities([]); setActivityOpen(false);
    followScroll.current = true; void refreshSessions();
    let completed = false;
    const save = async () => {
      turn.saveTimer = null;
      if (activeTurn.current !== turn) return;
      const saved = await repository.saveAnswer(turn.sessionId, turn.token, turn.answer);
      if (!saved && activeTurn.current === turn) void syncSessions();
    };
    const scheduleSave = () => { if (!turn.saveTimer) turn.saveTimer = setTimeout(() => { void save(); }, 200); };
    turn.heartbeat = setInterval(() => {
      if (activeTurn.current !== turn) return;
      void repository.renewTurn(turn.sessionId, turn.token).then((renewed) => { if (!renewed && activeTurn.current === turn) void syncSessions(); });
    }, 5000);
    try {
      const response = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: text, history }), signal: turn.controller.signal });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "We couldn’t send your message. Please try again.");
      }
      if (!response.body) throw new Error("The connection closed before a response arrived. Please try again.");
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      const handleEvent = (block: string) => {
        if (turn.controller.signal.aborted || activeTurn.current !== turn) return;
        const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        if (!data || data === "[DONE]") return;
        const event = JSON.parse(data) as StreamEvent;
        if (event.type === "status" && event.message) setActivities((list) => [...list, { message: event.message!, round: event.round, files: event.files }]);
        if (event.type === "delta" && event.text) {
          if (turn.answer.content.length + event.text.length > 64_000) throw new Error("This response is too long to save. Please ask a more focused question.");
          turn.answer = { ...turn.answer, content: turn.answer.content + event.text };
          setMessages((items) => items.map((item) => item.id === answer.id ? turn.answer : item));
          scheduleSave();
        }
        if (event.type === "sources") { turn.answer = { ...turn.answer, sources: event.sources || [] }; scheduleSave(); }
        if (event.type === "done") completed = true;
        if (event.type === "error") throw new Error(event.message || "Something interrupted the response. Please try again.");
      };
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) !== -1) { handleEvent(buffer.slice(0, boundary)); buffer = buffer.slice(boundary + 2); }
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleEvent(buffer);
      if (!completed && activeTurn.current === turn) throw new Error("The connection was interrupted. You can try your question again.");
    } catch (cause) {
      if (activeTurn.current === turn && !turn.controller.signal.aborted) {
        turn.controller.abort();
        setError(cause instanceof Error ? cause.message : "Something went wrong. Please try again.");
      }
    } finally {
      clearTurnTimers(turn);
      if (activeTurn.current === turn) {
        const saved = await repository.saveAnswer(turn.sessionId, turn.token, { ...turn.answer, incomplete: !completed }, true);
        if (activeTurn.current !== turn || !isCurrent()) return;
        activeTurn.current = null; pendingAttempt.current = null; busyRef.current = false; setBusy(false);
        if (saved && currentSessionId.current === saved.id) setMessages(saved.messages);
        void syncSessions(); textarea.current?.focus();
      }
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
            {message.incomplete && !(busy && index === messages.length - 1) && <p className="incomplete-note">This response was interrupted.</p>}
            {message.content && !(busy && index === messages.length - 1) && <div className="answer-actions"><button className="icon-button" onClick={() => void copy(message)} title={copiedId === message.id ? "Copied" : "Copy response"} aria-label={copiedId === message.id ? "Response copied" : "Copy response"}>{copiedId === message.id ? <Check size={15}/> : <Copy size={15}/>}</button>{message.sources?.length ? <span><BookOpen size={12}/>{message.sources.length} notice{message.sources.length === 1 ? "" : "s"} consulted</span> : null}</div>}
          </>}
        </article>)}</section>}
      </div>

      <div className={`composer-region ${hasMessages ? "thread-composer" : ""}`}>
        {hasMessages && showScrollDown && <button className="scroll-bottom icon-button" onClick={() => { scrollArea.current?.scrollTo({ top: scrollArea.current.scrollHeight, behavior: "smooth" }); followScroll.current = true; }} aria-label="Scroll to latest message"><ArrowDown size={18}/></button>}
        <div className="composer-inner">
          {storageWarning && <div className="feedback-banner notice-banner" role="status"><Info size={15}/><span>{storageWarning}</span><button className="banner-dismiss" aria-label="Dismiss storage notice" onClick={() => setStorageWarning(null)}><X size={15}/></button></div>}
          {error && <div className="feedback-banner error-banner" role="alert"><Info size={16}/><span>{error}</span>{lastPrompt.current && !busy && <button onClick={() => void send(lastPrompt.current)}><RotateCcw size={13}/>Retry</button>}<button className="banner-dismiss" aria-label="Dismiss error" onClick={() => setError(null)}><X size={15}/></button></div>}
          {notice && <div className="feedback-banner notice-banner" role="status"><Info size={15}/><span>{notice}</span><button className="banner-dismiss" aria-label="Dismiss notification" onClick={() => setNotice(null)}><X size={15}/></button></div>}
          <form className={`composer ${busy ? "composer-busy" : ""}`} onSubmit={(event) => { event.preventDefault(); void send(); }}>
            <label htmlFor="chat-message" className="sr-only">Your question for HelloInha</label>
            <textarea ref={textarea} id="chat-message" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={hasMessages ? "Ask a follow-up question…" : "What would you like to know about Inha?"} rows={1} maxLength={4000} disabled={loadingSession} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy) void send(); } }}/>
            <div className="composer-bottom"><div className="composer-right"><span className="enter-hint">{draft.length > 3800 ? `${draft.length}/4000` : "Enter ↵"}</span>{busy ? <button type="button" className="send-button stop-button" aria-label="Stop response" title="Stop response" onClick={() => stopActive("Response stopped.")}><Square size={15} fill="currentColor"/></button> : <button type="submit" className="send-button" disabled={!draft.trim() || initialLoading || loadingSession} aria-label="Send message" title="Send message"><ArrowUp size={20}/></button>}</div></div>
          </form>

        </div>
      </div>
    </main>

    <span className="sr-only" role="status" aria-live="polite">{busy ? currentActivity?.message || "Preparing your response" : copiedId ? "Response copied" : ""}</span>
  </div>;
}
