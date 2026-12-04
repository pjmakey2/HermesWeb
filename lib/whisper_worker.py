"""Transcribe audio para el dictado de HermesWeb (faster-whisper, corre en la CPU de esta máquina).

Proceso de larga vida: lee pedidos JSON por stdin, uno por línea  {"id": 1, "file": "/ruta.webm", "lang": "es"}
y responde por stdout                                                {"id": 1, "text": "..."}  o  {"id": 1, "error": "..."}
El modelo se carga en el primer pedido y queda en memoria. Si pasa HERMES_WHISPER_IDLE segundos sin
pedidos, el proceso termina para liberar RAM (HermesWeb lo vuelve a lanzar cuando haga falta).
"""
import json, os, sys, threading, time

MODEL = os.environ.get('HERMES_WHISPER_MODEL', 'small')
IDLE = int(os.environ.get('HERMES_WHISPER_IDLE', '900'))
model = None
last = time.time()


def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def watchdog():
    while True:
        time.sleep(30)
        if time.time() - last > IDLE:
            os._exit(0)


def load():
    global model
    if model is None:
        from faster_whisper import WhisperModel
        model = WhisperModel(MODEL, device='cpu', compute_type='int8', cpu_threads=min(8, os.cpu_count() or 4))
    return model


threading.Thread(target=watchdog, daemon=True).start()
out({'ready': True, 'model': MODEL})
for line in sys.stdin:
    last = time.time()
    try:
        req = json.loads(line)
    except ValueError:
        continue
    if req.get('warm'):   # precarga (al arrancar HermesWeb): descarga el modelo la primera vez
        try:
            load(); out({'id': req.get('id'), 'warm': True})
        except Exception as e:  # noqa: BLE001
            out({'id': req.get('id'), 'error': str(e)})
        continue
    try:
        t0 = time.time()
        segments, info = load().transcribe(req['file'], language=req.get('lang') or None, vad_filter=True, beam_size=5)
        text = ' '.join(s.text.strip() for s in segments).strip()
        out({'id': req.get('id'), 'text': text, 'lang': info.language, 'secs': round(time.time() - t0, 2), 'audio': round(info.duration, 1)})
    except Exception as e:  # noqa: BLE001 — cualquier error vuelve como respuesta, el proceso sigue
        out({'id': req.get('id'), 'error': str(e)})
    last = time.time()
