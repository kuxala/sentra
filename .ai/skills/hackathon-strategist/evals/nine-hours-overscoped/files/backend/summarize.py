import json
import os

from openai import OpenAI

client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])

PROMPT = """Turn this clinical dictation into a SOAP note. Return JSON with keys subjective, objective, assessment, plan.
Dictation: {text}"""


def to_soap(text: str) -> dict:
    response = client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": PROMPT.format(text=text)}],
        response_format={"type": "json_object"},
    )
    return json.loads(response.choices[0].message.content)
