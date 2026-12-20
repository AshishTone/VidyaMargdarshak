const express = require("express");
const {
  synthesizeVoiceController,
  translateOnlyController,
} = require("../controllers/voiceController");

const router = express.Router();

// POST /api/v1/voice/tts - Generates voice audio for selected language (en or mr)
router.post("/tts", synthesizeVoiceController);

// POST /api/v1/voice/translate - Translates text to Marathi
router.post("/translate", translateOnlyController);

module.exports = router;
