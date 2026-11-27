# MedScribe
Voice → structured clinical note. Doctor taps record, talks for 60s, gets a SOAP note they can paste into the EHR.

Stack: FastAPI backend, vanilla JS frontend, Whisper for transcription, LLM for SOAP structuring.

Run: `uvicorn backend.app:app --port 8000`, open `frontend/index.html`.
