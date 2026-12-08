"""Ouvido do ditado no Mac: faster-whisper no processador, sem a Nina.

Instalar (uma vez):
    python3 -m venv ~/.canteiro-ditado
    ~/.canteiro-ditado/bin/pip install faster-whisper sounddevice
"""
import os

PAUSA = 0.8     # segundos calado que fecham a frase
MODELO = os.environ.get('CANTEIRO_WHISPER', 'small')
_modelo = None


def _carregar():
    global _modelo
    if _modelo is None:
        from faster_whisper import WhisperModel
        try:    # ja baixado: nao vai a internet
            _modelo = WhisperModel(MODELO, device='cpu', compute_type='int8', local_files_only=True)
        except Exception:
            _modelo = WhisperModel(MODELO, device='cpu', compute_type='int8')
    return _modelo


def transcrever(caminho):
    # vad_filter: barulho sem fala nao vira frase inventada.
    partes, _ = _carregar().transcribe(
        caminho, language='pt', beam_size=5, vad_filter=True,
        condition_on_previous_text=False)
    return ' '.join(p.text.strip() for p in partes).strip()
