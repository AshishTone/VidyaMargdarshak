const { asyncHandler } = require("../utils/asyncHandler");
const { generateSpeech, translateToMarathi, cleanTextForSpeech } = require("../services/voiceService");

const synthesizeVoiceController = asyncHandler(async (req, res) => {
  const { text, language = "en" } = req.body;

  const result = await generateSpeech({ text, language });
  res.json({
    success: true,
    data: result,
  });
});

const translateOnlyController = asyncHandler(async (req, res) => {
  const { text } = req.body;
  const cleaned = cleanTextForSpeech(text);
  const translation = await translateToMarathi(cleaned);
  res.json({
    success: true,
    data: {
      original: cleaned,
      translation,
      language: "mr",
    },
  });
});

module.exports = {
  synthesizeVoiceController,
  translateOnlyController,
};
