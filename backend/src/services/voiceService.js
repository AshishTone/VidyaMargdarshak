const crypto = require("crypto");
const env = require("../config/env");
const { ApiError } = require("../utils/ApiError");

// In-memory cache for generated TTS audio to avoid re-generating and wasting ElevenLabs credits
const audioCache = new Map();
const MAX_CACHE_ENTRIES = 100;

/**
 * Strips markdown and citations so spoken audio sounds natural.
 * Also limits text length to preserve ElevenLabs quota.
 */
function cleanTextForSpeech(rawText, maxLength = 800) {
  if (!rawText || typeof rawText !== "string") return "";

  let text = rawText
    // Remove citations and bracket references
    .replace(/\[(?:Source:?\s*)?[^\]]*?\.(?:md|json|txt|pdf|html|csv)[^\]]*?\]/gi, "")
    .replace(/\[(?:Source|Reference|Ref):\s*[^\]]+?\]/gi, "")
    .replace(/\[\s*\d+(?:\s*,\s*\d+)*\s*\]/g, "")
    .replace(/\[([^\]]+)\]\([^\)]+\)/g, "$1") // [Link](url) -> Link
    .replace(/\n*(?:\*\*|__)?(?:sources?|references?):(?:\*\*|__)?[\s\S]*$/gi, "")
    // Remove markdown formatting
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/`+([^`]+)`+/g, "$1")
    .replace(/^[\*\-•]\s+/gm, "")
    .replace(/^\d+[\.\)]\s+/gm, "")
    // Remove emojis that may interrupt speech flow
    .replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, "")
    // Normalize whitespace
    .replace(/\s+/g, " ")
    .trim();

  // If text is longer than max length, break cleanly at a sentence end
  if (text.length > maxLength) {
    const sub = text.slice(0, maxLength);
    const lastPunct = Math.max(sub.lastIndexOf("."), sub.lastIndexOf("?"), sub.lastIndexOf("!"));
    if (lastPunct > maxLength * 0.5) {
      text = sub.slice(0, lastPunct + 1);
    } else {
      text = sub.trim() + "...";
    }
  }

  return text;
}

/**
 * Translates English text to Marathi using Dharun API
 */
async function translateToMarathi(englishText) {
  if (!englishText || !englishText.trim()) {
    throw new ApiError(400, "Text is required for translation");
  }

  try {
    const response = await fetch("https://api.dharun.dev/v1/translate?from=en&to=mr", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: englishText }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new Error(`Translation API responded with ${response.status}: ${errText}`);
    }

    const result = await response.json();
    const marathiText = result?.data?.translation;

    if (!marathiText) {
      throw new Error("Translation API did not return translated text");
    }

    return marathiText.trim();
  } catch (err) {
    console.error("[Translation Error]", err.message);
    throw new ApiError(502, `Failed to translate text to Marathi: ${err.message}`);
  }
}

/**
 * Synthesizes speech using ElevenLabs API.
 * Uses eleven_multilingual_v2 model for English and Marathi.
 * Only processes the selected language to save credits.
 */
async function generateSpeech({ text, language = "en" }) {
  if (!text || !text.trim()) {
    throw new ApiError(400, "Text is required to generate speech");
  }

  const lang = (language || "en").toLowerCase();
  if (lang !== "en" && lang !== "mr") {
    throw new ApiError(400, "Invalid language. Allowed values: 'en', 'mr'");
  }

  if (!env.elevenlabsApiKey) {
    throw new ApiError(500, "ELEVENLABS_API_KEY is not configured in backend .env");
  }

  const cleanedEnglish = cleanTextForSpeech(text);
  if (!cleanedEnglish) {
    throw new ApiError(400, "Text contains no speakable content");
  }

  let textToSynthesize = cleanedEnglish;
  let translatedText = null;

  // If Marathi is requested, translate only Marathi (saving credits by not generating English)
  if (lang === "mr") {
    translatedText = await translateToMarathi(cleanedEnglish);
    textToSynthesize = translatedText;
  }

  // Check cache to avoid wasting credits on repeated requests
  const textHash = crypto.createHash("sha256").update(textToSynthesize).digest("hex");
  const cacheKey = `${lang}:${textHash}`;

  if (audioCache.has(cacheKey)) {
    const cached = audioCache.get(cacheKey);
    return {
      audio: cached.audio,
      translatedText: cached.translatedText,
      language: lang,
      cached: true,
    };
  }

  const voiceId = env.elevenlabsVoiceId || "JBFqnCBsd6RMkjVDRZzb";
  const elevenLabsUrl = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`;

  try {
    const response = await fetch(elevenLabsUrl, {
      method: "POST",
      headers: {
        "xi-api-key": env.elevenlabsApiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text: textToSynthesize,
        model_id: "eleven_multilingual_v2",
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.75,
        },
      }),
    });

    if (!response.ok) {
      let errorDetails = "";
      try {
        const errorJson = await response.json();
        errorDetails = errorJson.detail?.message || JSON.stringify(errorJson);
      } catch {
        errorDetails = await response.text();
      }

      console.error("[ElevenLabs API Error]", response.status, errorDetails);
      throw new ApiError(
        response.status >= 500 ? 502 : response.status,
        `ElevenLabs error (${response.status}): ${errorDetails}`
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const base64Audio = `data:audio/mpeg;base64,${buffer.toString("base64")}`;

    // Cache the result
    if (audioCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = audioCache.keys().next().value;
      audioCache.delete(oldestKey);
    }

    const payload = {
      audio: base64Audio,
      translatedText,
      language: lang,
      cached: false,
    };

    audioCache.set(cacheKey, payload);

    return payload;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    console.error("[TTS Synthesis Error]", err);
    throw new ApiError(500, `Speech synthesis failed: ${err.message}`);
  }
}

module.exports = {
  cleanTextForSpeech,
  translateToMarathi,
  generateSpeech,
};
