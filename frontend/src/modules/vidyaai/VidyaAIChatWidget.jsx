import React, { useState, useRef, useEffect } from 'react';
import './VidyaAIChatWidget.css';

const API_BASE_URL =
  (typeof window !== 'undefined' && (window.VIDYAAI_API_URL || window.VIDYAMARGDARSHAK_API_URL)) ||
  (import.meta.env && import.meta.env.VITE_VIDYAAI_API_URL) ||
  'http://127.0.0.1:8000';

const BACKEND_API_URL =
  (typeof window !== 'undefined' && window.VIDYAMARGDARSHAK_BACKEND_URL) ||
  (import.meta.env && import.meta.env.VITE_API_URL) ||
  'http://localhost:5000/api/v1';

function escapeHtml(text) {
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  };
  return text.replace(/[&<>"']/g, (m) => map[m]);
}

function cleanTitle(title, source) {
  if (title && title.trim()) {
    return title.trim();
  }
  if (!source) return 'Knowledge Guide';
  const filename = source.split(/[/\\]/).pop() || source;
  return filename
    .replace(/^\d+[-_]?/, '')
    .replace(/\.(md|json|txt|pdf)$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatMarkdown(rawText) {
  if (!rawText) return '';

  // 1. Strip any bracketed citations or file references completely
  let text = rawText
    .replace(/\[(?:Source:?\s*)?[^\]]*?\.(?:md|json|txt|pdf|html|csv)[^\]]*?\]/gi, '')
    .replace(/\[(?:Source|Reference|Ref):\s*[^\]]+?\]/gi, '')
    .replace(/\[\s*\d+(?:\s*,\s*\d+)*\s*\]/g, '')
    .replace(/\n*(?:\*\*|__)?(?:sources?|references?):(?:\*\*|__)?[\s\S]*$/gi, '')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();

  // 2. Escape HTML entities
  let escaped = escapeHtml(text);

  // 3. Helper to format inline styling (bold, italic, code) cleanly
  function inlineFormat(str) {
    return str
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/__(.+?)__/g, '<strong>$1</strong>')
      .replace(/`([^`]+?)`/g, '<code>$1</code>')
      .replace(/(^|[^\*])\*([^\*\s][^\*]*?)\*([^\*]|$)/g, '$1<em>$2</em>$3')
      .replace(/\*\*/g, '')
      .replace(/(^|\s)\*(?=\s|$)/g, '$1');
  }

  // 4. Process line-by-line for structured lists and paragraphs
  const lines = escaped.split(/\r?\n/);
  const outputBlocks = [];
  let inUl = false;
  let inOl = false;

  function closeLists() {
    if (inUl) {
      outputBlocks.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      outputBlocks.push('</ol>');
      inOl = false;
    }
  }

  for (let line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeLists();
      continue;
    }

    // Headings: ###, ##, #
    const headerMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headerMatch) {
      closeLists();
      const level = headerMatch[1].length;
      const tag = level <= 2 ? 'h4' : 'h5';
      outputBlocks.push(`<${tag} class="vm-md-heading">${inlineFormat(headerMatch[2])}</${tag}>`);
      continue;
    }

    // Bullet List Items: *, -, •
    const bulletMatch = trimmed.match(/^[\*\-•]\s+(.+)$/);
    if (bulletMatch) {
      if (inOl) {
        outputBlocks.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        outputBlocks.push('<ul class="vm-md-list">');
        inUl = true;
      }
      outputBlocks.push(`<li>${inlineFormat(bulletMatch[1])}</li>`);
      continue;
    }

    // Numbered List Items: 1., 2), etc.
    const numberMatch = trimmed.match(/^\d+[\.\)]\s+(.+)$/);
    if (numberMatch) {
      if (inUl) {
        outputBlocks.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        outputBlocks.push('<ol class="vm-md-list">');
        inOl = true;
      }
      outputBlocks.push(`<li>${inlineFormat(numberMatch[1])}</li>`);
      continue;
    }

    // Regular paragraph line
    closeLists();
    outputBlocks.push(`<p class="vm-md-p">${inlineFormat(trimmed)}</p>`);
  }

  closeLists();
  return outputBlocks.join('');
}

export default function VidyaAIChatWidget() {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      role: 'bot',
      text: '👋 Hi! How can **VidyaAI** help you today?',
      isWelcome: true,
      sources: []
    }
  ]);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [activeSourcesIndex, setActiveSourcesIndex] = useState(null);

  // Voice output states (EN & MR)
  const [playingVoice, setPlayingVoice] = useState(null); // { msgId, lang }
  const [loadingVoice, setLoadingVoice] = useState(null); // { msgId, lang }
  const [marathiTranslations, setMarathiTranslations] = useState({}); // { [msgId]: translatedText }
  const [showMarathiText, setShowMarathiText] = useState({}); // { [msgId]: boolean }
  const [voiceError, setVoiceError] = useState(null);

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const chatWindowRef = useRef(null);
  const audioRef = useRef(null);
  const audioCacheRef = useRef(new Map());

  // Cleanup audio playback when widget unmounts
  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const handleCloseChat = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setPlayingVoice(null);
    setIsOpen(false);
  };

  const playAudioSource = (audioSource, msgId, lang) => {
    try {
      const audio = new Audio(audioSource);
      audioRef.current = audio;

      audio.onplay = () => {
        setPlayingVoice({ msgId, lang });
      };

      audio.onended = () => {
        setPlayingVoice(null);
        audioRef.current = null;
      };

      audio.onerror = (e) => {
        console.error('Audio playback error', e);
        setPlayingVoice(null);
        audioRef.current = null;
        setVoiceError('Audio playback failed in browser');
        setTimeout(() => setVoiceError(null), 4000);
      };

      audio.play().catch((err) => {
        console.error('Audio play error:', err);
        setPlayingVoice(null);
        audioRef.current = null;
      });
    } catch (err) {
      console.error('Failed to create Audio instance:', err);
      setPlayingVoice(null);
    }
  };

  const handleVoicePlay = async (msgId, text, lang) => {
    // If the clicked language is currently playing for this message, toggle pause/stop
    if (playingVoice && playingVoice.msgId === msgId && playingVoice.lang === lang) {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      setPlayingVoice(null);
      return;
    }

    // Stop whatever audio was playing before starting new one
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setPlayingVoice(null);
    setVoiceError(null);

    const cacheKey = `${msgId}_${lang}`;

    // If already generated and cached on frontend, play immediately (0 ElevenLabs credits!)
    if (audioCacheRef.current.has(cacheKey)) {
      const cached = audioCacheRef.current.get(cacheKey);
      playAudioSource(cached, msgId, lang);
      return;
    }

    setLoadingVoice({ msgId, lang });

    try {
      const res = await fetch(`${BACKEND_API_URL}/voice/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          language: lang
        })
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || `Voice synthesis failed (${res.status})`);
      }

      const resData = await res.json();
      const audioUrl = resData?.data?.audio;

      if (!audioUrl) {
        throw new Error('No audio returned by server');
      }

      // If Marathi translation was returned, store it for reading along
      if (lang === 'mr' && resData?.data?.translatedText) {
        setMarathiTranslations((prev) => ({
          ...prev,
          [msgId]: resData.data.translatedText
        }));
      }

      // Cache audio for replay without using ElevenLabs credits
      audioCacheRef.current.set(cacheKey, audioUrl);

      playAudioSource(audioUrl, msgId, lang);
    } catch (err) {
      console.error('TTS error:', err);
      setVoiceError(err.message);
      setTimeout(() => setVoiceError(null), 5000);
    } finally {
      setLoadingVoice(null);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        inputRef.current?.focus();
      }, 100);
    }
  }, [isOpen]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  // Close sources popover on outside click
  useEffect(() => {
    function handleClickOutside(e) {
      if (!e.target.closest('.vm-sources-wrapper')) {
        setActiveSourcesIndex(null);
      }
    }
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  const handleSendMessage = async (textToSend) => {
    const text = (textToSend || inputText).trim();
    if (!text || isLoading) return;

    const userMsg = {
      id: Date.now().toString(),
      role: 'user',
      text
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputText('');
    setIsLoading(true);

    // Build chat history for context
    const chatHistory = messages
      .filter((m) => !m.isWelcome)
      .slice(-6)
      .map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        content: m.text
      }));
    chatHistory.push({ role: 'user', content: text });

    try {
      const res = await fetch(`${API_BASE_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          history: chatHistory
        })
      });

      if (!res.ok) {
        throw new Error(`Server returned status ${res.status}`);
      }

      const data = await res.json();
      const botMsg = {
        id: (Date.now() + 1).toString(),
        role: 'bot',
        text: data.answer,
        sources: data.sources || []
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch (err) {
      const errorMsg = {
        id: (Date.now() + 1).toString(),
        role: 'bot',
        text: `Sorry, I could not connect to the VidyaAI backend (${err.message}). Make sure the API server is running on ${API_BASE_URL}.`,
        isError: true,
        sources: []
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setIsLoading(false);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  };

  const handleFormSubmit = (e) => {
    e.preventDefault();
    handleSendMessage();
  };

  const handleChipClick = (query) => {
    handleSendMessage(query);
  };

  return (
    <div id="vm-widget-container">
      {/* Floating Circular Trigger Button */}
      <button
        id="vm-trigger-btn"
        className="vm-floating-trigger"
        title="Ask VidyaAI"
        onClick={() => setIsOpen((prev) => !prev)}
        type="button"
      >
        <span className="vm-pulse-dot" />
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            d="M8 10h.01M12 10h.01M16 10h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
          />
        </svg>
      </button>

      {/* Chatbox Window Container */}
      <div ref={chatWindowRef} id="vm-chat-box" className={`vm-chat-window ${isOpen ? 'open' : ''}`}>
        {/* Header */}
        <div className="vm-chat-header">
          <div className="vm-header-left">
            <div className="vm-avatar">🎓</div>
            <div className="vm-header-info">
              <h3>VidyaAI</h3>
              <div className="vm-header-status">
                <span className="vm-status-indicator" />
                <span>Online</span>
              </div>
            </div>
          </div>
          <button
            id="vm-close-btn"
            className="vm-close-btn"
            title="Close Chat"
            onClick={handleCloseChat}
            type="button"
          >
            <svg style={{ width: '20px', height: '20px' }} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Voice Error Notice */}
        {voiceError && (
          <div className="vm-voice-error-toast">
            <span>⚠️ {voiceError}</span>
            <button
              type="button"
              className="vm-voice-error-close"
              onClick={() => setVoiceError(null)}
              title="Dismiss"
            >
              &times;
            </button>
          </div>
        )}

        {/* Chat messages area */}
        <div id="vm-messages" className="vm-chat-messages">
          {messages.map((msg, index) => {
            const isBot = msg.role === 'bot';
            return (
              <div key={msg.id} className={`vm-message ${msg.role}`}>
                <div className="vm-message-bubble">
                  {isBot ? (
                    <div dangerouslySetInnerHTML={{ __html: formatMarkdown(msg.text) }} />
                  ) : (
                    <p className="vm-md-p">{escapeHtml(msg.text)}</p>
                  )}

                  {msg.isWelcome && (
                    <div className="vm-suggestions">
                      <button
                        type="button"
                        className="vm-suggestion-chip"
                        onClick={() => handleChipClick('How does Maharashtra CAP admission work?')}
                      >
                        CAP Admissions
                      </button>
                      <button
                        type="button"
                        className="vm-suggestion-chip"
                        onClick={() => handleChipClick('What is the difference between B.Tech CSE and BCA?')}
                      >
                        B.Tech vs BCA
                      </button>
                      <button
                        type="button"
                        className="vm-suggestion-chip"
                        onClick={() =>
                          handleChipClick('What documents are needed for Caste Validity Certificate in Maharashtra?')
                        }
                      >
                        Caste Validity
                      </button>
                      <button
                        type="button"
                        className="vm-suggestion-chip"
                        onClick={() => handleChipClick('What is the eligibility criteria for NEET UG?')}
                      >
                        NEET UG
                      </button>
                    </div>
                  )}

                  {isBot && msg.sources && msg.sources.length > 0 && (
                    <div
                      className={`vm-sources-wrapper ${activeSourcesIndex === index ? 'active' : ''}`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="vm-sources-btn"
                        title="Click or hover to view verified sources"
                        onClick={() =>
                          setActiveSourcesIndex((prev) => (prev === index ? null : index))
                        }
                      >
                        <svg className="vm-sources-icon" viewBox="0 0 20 20" fill="currentColor">
                          <path d="M9 4.804A7.968 7.968 0 005.5 4c-1.255 0-2.443.29-3.5.804v10A7.969 7.969 0 015.5 14c1.669 0 3.218.51 4.5 1.385A7.962 7.962 0 0114.5 14c1.255 0 2.443.29 3.5.804v-10A7.968 7.968 0 0014.5 4c-1.255 0-2.443.29-3.5.804V12a1 1 0 11-2 0V4.804z" />
                        </svg>
                        <span>Sources ({msg.sources.length})</span>
                      </button>
                      <div className="vm-sources-toast">
                        <div className="vm-sources-toast-header">
                          <span>📚 Consulted Knowledge Base ({msg.sources.length})</span>
                          <button
                            type="button"
                            className="vm-sources-toast-close"
                            title="Close"
                            onClick={() => setActiveSourcesIndex(null)}
                          >
                            &times;
                          </button>
                        </div>
                        <div className="vm-sources-toast-body">
                          {msg.sources.map((s, sIdx) => {
                            const title = cleanTitle(s.title, s.source);
                            const metaInfo = [];
                            if (s.category) metaInfo.push(s.category);
                            if (s.section && s.section !== 'Overview') metaInfo.push(s.section);

                            return (
                              <div key={sIdx} className="vm-source-item">
                                <div className="vm-source-title">📄 {title}</div>
                                {metaInfo.length > 0 && (
                                  <div className="vm-source-meta">{metaInfo.join(' • ')}</div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Voice Output Toolbar for VidyaAI Bot Response (English & Marathi) */}
                  {isBot && !msg.isWelcome && !msg.isError && (
                    <div className="vm-voice-toolbar">
                      <div className="vm-voice-label">
                        <svg className="vm-voice-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                            d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z"
                          />
                        </svg>
                        <span>Listen:</span>
                      </div>

                      <div className="vm-voice-actions">
                        {/* English Voice Option */}
                        <button
                          type="button"
                          className={`vm-voice-btn ${
                            playingVoice?.msgId === msg.id && playingVoice?.lang === 'en'
                              ? 'playing'
                              : loadingVoice?.msgId === msg.id && loadingVoice?.lang === 'en'
                              ? 'loading'
                              : ''
                          }`}
                          onClick={() => handleVoicePlay(msg.id, msg.text, 'en')}
                          disabled={Boolean(loadingVoice && !(loadingVoice.msgId === msg.id && loadingVoice.lang === 'en'))}
                          title="Listen to response in English"
                        >
                          {loadingVoice?.msgId === msg.id && loadingVoice?.lang === 'en' ? (
                            <span className="vm-voice-spinner" />
                          ) : playingVoice?.msgId === msg.id && playingVoice?.lang === 'en' ? (
                            <svg className="vm-btn-icon" viewBox="0 0 24 24" fill="currentColor">
                              <rect x="6" y="4" width="4" height="16" rx="1" />
                              <rect x="14" y="4" width="4" height="16" rx="1" />
                            </svg>
                          ) : (
                            <svg className="vm-btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                            </svg>
                          )}
                          <span>EN</span>
                        </button>

                        {/* Marathi Voice Option */}
                        <button
                          type="button"
                          className={`vm-voice-btn ${
                            playingVoice?.msgId === msg.id && playingVoice?.lang === 'mr'
                              ? 'playing'
                              : loadingVoice?.msgId === msg.id && loadingVoice?.lang === 'mr'
                              ? 'loading'
                              : ''
                          }`}
                          onClick={() => handleVoicePlay(msg.id, msg.text, 'mr')}
                          disabled={Boolean(loadingVoice && !(loadingVoice.msgId === msg.id && loadingVoice.lang === 'mr'))}
                          title="मराठीत ऐका (Listen to response in Marathi)"
                        >
                          {loadingVoice?.msgId === msg.id && loadingVoice?.lang === 'mr' ? (
                            <span className="vm-voice-spinner" />
                          ) : playingVoice?.msgId === msg.id && playingVoice?.lang === 'mr' ? (
                            <svg className="vm-btn-icon" viewBox="0 0 24 24" fill="currentColor">
                              <rect x="6" y="4" width="4" height="16" rx="1" />
                              <rect x="14" y="4" width="4" height="16" rx="1" />
                            </svg>
                          ) : (
                            <svg className="vm-btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                            </svg>
                          )}
                          <span>MR (मराठी)</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Collapsible Marathi Translation Accordion */}
                  {isBot && marathiTranslations[msg.id] && (
                    <div className="vm-marathi-preview-wrapper">
                      <button
                        type="button"
                        className="vm-marathi-toggle-btn"
                        onClick={() =>
                          setShowMarathiText((prev) => ({
                            ...prev,
                            [msg.id]: !prev[msg.id]
                          }))
                        }
                      >
                        <span>📜 {showMarathiText[msg.id] ? 'मराठी मजकूर लपवा' : 'मराठी मजकूर पहा (Marathi Text)'}</span>
                        <span className="vm-toggle-arrow">{showMarathiText[msg.id] ? '▲' : '▼'}</span>
                      </button>
                      {showMarathiText[msg.id] && (
                        <div className="vm-marathi-text-content">
                          <p>{marathiTranslations[msg.id]}</p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {isLoading && (
            <div id="vm-typing-indicator" className="vm-message bot">
              <div className="vm-typing-indicator">
                <div className="vm-dot" />
                <div className="vm-dot" />
                <div className="vm-dot" />
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Input Area */}
        <form id="vm-chat-form" className="vm-chat-input-area" onSubmit={handleFormSubmit}>
          <input
            ref={inputRef}
            type="text"
            id="vm-user-input"
            placeholder="Ask VidyaAI..."
            autoComplete="off"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            disabled={isLoading}
          />
          <button
            type="submit"
            id="vm-send-btn"
            className="vm-send-btn"
            title="Send message"
            disabled={isLoading || !inputText.trim()}
          >
            <svg style={{ width: '18px', height: '18px' }} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
            </svg>
          </button>
        </form>
      </div>
    </div>
  );
}
