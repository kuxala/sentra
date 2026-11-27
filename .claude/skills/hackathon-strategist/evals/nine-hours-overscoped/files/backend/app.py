from fastapi import FastAPI, UploadFile

from backend.summarize import to_soap

app = FastAPI()


@app.post("/transcribe")
async def transcribe(audio: UploadFile):
    # TODO: call whisper. hardcoded for now so I can test summarize
    return {"text": "Patient reports three days of sore throat and mild fever. No cough. Taking ibuprofen."}


@app.post("/note")
async def note(payload: dict):
    return {"soap": to_soap(payload["text"])}
