"""Ouvido do ditado no Mac e no Linux: faster-whisper no processador, sem a Nina.

Instalar (uma vez):
    python3 -m venv ~/.canteiro-ditado
    ~/.canteiro-ditado/bin/pip install faster-whisper sounddevice   (no Linux, so faster-whisper)
"""
import os
import wave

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


def _amostras(caminho):
    """O .wav do ditado.py (16 kHz, mono, 16 bits) ja no formato do modelo.

    Pelo caminho, o faster-whisper abriria com o PyAV, e o 1.2.1 quebra com o
    PyAV novo (open() sem metadata_errors).
    """
    import numpy as np
    with wave.open(caminho, 'rb') as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').astype('float32') / 32768


def transcrever(caminho):
    # vad_filter: barulho sem fala nao vira frase inventada.
    partes, _ = _carregar().transcribe(
        _amostras(caminho), language='pt', beam_size=5, vad_filter=True,
        condition_on_previous_text=False)
    return ' '.join(p.text.strip() for p in partes).strip()
