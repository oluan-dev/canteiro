"""Ditado do Canteiro: ouve o microfone sem parar e imprime cada frase que entendeu.

Roda com o Python do venv-tts da Nina e usa a transcricao dela (faster-whisper na
placa de video, com a lista de nomes do usuario). Linha que comeca com '#' e aviso;
as outras sao o texto ditado. Para quando a entrada (stdin) fecha, depois de
transcrever o que ja tinha ouvido.

    python ditado.py [nome do microfone | arquivo.wav para teste]
"""
import array
import collections
import math
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import wave

# <Jarvis>\venv-tts\Scripts\python.exe -> <Jarvis>
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(sys.executable))))
MAC = sys.platform == 'darwin'
LINUX = sys.platform.startswith('linux')
if MAC or LINUX:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import ouvido_mac as ouvido  # noqa: E402
else:
    from nina import ouvido  # noqa: E402

sys.stdout.reconfigure(encoding='utf-8')
SEM_JANELA = 0 if MAC or LINUX else 0x08000000
TAXA = 16000
BLOCO = 480                                # 30 ms de audio
PAUSA = round(ouvido.PAUSA * 1000 / 30)    # blocos calados que fecham a frase
ANTES = 10                                 # 0,3 s antes da fala: nao come a primeira silaba
LIMITE = 30 * 1000 // 30                   # frase de mais de 30 s e cortada ali
# ponytail: limiar fixo. A sala deu -66 dB de media e -45 de pico no microfone USB
# (26/11); o -32 da Nina foi medido no celular. Se cortar fala baixa, medir o
# fundo no primeiro segundo e somar uma margem.
LIMIAR = -45 if MAC or LINUX else -40


MARGEM = 10                                # dB acima do fundo que ja contam como fala (Linux)


def limiar_do(fundo):
    """Limiar pelo ruido da sala: no Linux cada notebook vem com um ganho diferente."""
    if not LINUX or len(fundo) < 15:
        return LIMIAR
    return min(max(sorted(fundo)[len(fundo) // 10] + MARGEM, LIMIAR), -12)


def diga(linha):
    print(linha, flush=True)


def escolher(pedido):
    if pedido:
        return pedido
    saida = subprocess.run(
        ['ffmpeg', '-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
        capture_output=True, text=True, encoding='utf-8', errors='replace',
        creationflags=SEM_JANELA).stderr
    lista = [l.split('"')[1] for l in saida.splitlines() if '(audio)' in l and '"' in l]
    # Fone Bluetooth como microfone cai para maos-livres e entende mal (ouvido.py).
    bons = [m for m in lista if not any(p in m.lower() for p in ('headset', 'hands-free'))]
    return (bons or lista or [''])[0]


def volume(bloco):
    rms = math.sqrt(sum(x * x for x in bloco) / len(bloco))
    return 20 * math.log10(rms / 32768) if rms else -100.0


def wav(blocos):
    fd, caminho = tempfile.mkstemp(suffix='.wav')
    os.close(fd)
    junta = array.array('h')
    for b in blocos:
        junta.extend(b)
    with wave.open(caminho, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(TAXA)
        w.writeframes(junta.tobytes())
    return caminho


def transcritor(fila):
    ouvido._carregar()          # o modelo sobe enquanto o microfone ja grava
    diga('#pronto')
    while (caminho := fila.get()) is not None:
        try:
            texto = ouvido.transcrever(caminho)
            if texto:
                diga(texto)
        except Exception as erro:
            diga('#erro ' + str(erro))
        finally:
            try:
                os.unlink(caminho)
            except OSError:
                pass


def abrir_mac(alvo):
    """Microfone (ou .wav de teste) no Mac: devolve a funcao que da o proximo bloco."""
    if os.path.isfile(alvo):
        w = wave.open(alvo, 'rb')       # teste: 16 kHz, mono, 16 bits
        diga('#microfone ' + alvo)
        return lambda: w.readframes(BLOCO)
    import sounddevice as sd
    fila = queue.Queue()
    entrada = sd.RawInputStream(
        samplerate=TAXA, blocksize=BLOCO, channels=1, dtype='int16', device=alvo or None,
        callback=lambda dados, *_: fila.put(bytes(dados)))
    entrada.start()
    diga('#microfone ' + sd.query_devices(entrada.device, 'input')['name'])
    # Quem chamou fechou a entrada: acabou o ditado.
    threading.Thread(target=lambda: (sys.stdin.read(), fila.put(b'')), daemon=True).start()
    mudo = [0]

    def ler():
        dados = fila.get()
        # Sem permissao o macOS nao da erro: entrega silencio absoluto.
        if mudo[0] is not None and dados:
            mudo[0] = None if any(dados) else mudo[0] + 1
            if mudo[0] == 100:
                diga('#erro o microfone só entrega silêncio. Libere o Visual Studio Code em '
                     'Ajustes do Sistema > Privacidade e Segurança > Microfone e reabra o VS Code.')
        if not dados:
            entrada.stop()
        return dados
    ler.entrada = entrada   # segura o microfone aberto
    return ler


def abrir_linux(alvo):
    """No Linux: o proprio servidor de som (PipeWire ou PulseAudio) grava e converte."""
    if shutil.which('parec'):
        cmd = ['parec', '--rate=%d' % TAXA, '--channels=1', '--format=s16le', '--latency-msec=30',
               '--client-name=Canteiro', *(['--device=' + alvo] if alvo else [])]
    elif shutil.which('arecord'):
        cmd = ['arecord', '-q', '-t', 'raw', '-f', 'S16_LE', '-r', str(TAXA), '-c', '1',
               *(['-D', alvo] if alvo else [])]
    else:
        raise RuntimeError('falta o parec (pacote pulseaudio-utils) ou o arecord (alsa-utils)')
    diga('#microfone ' + (alvo or 'padrão do sistema'))
    ff = subprocess.Popen(cmd, stdout=subprocess.PIPE, stdin=subprocess.DEVNULL)
    # Quem chamou fechou a entrada: acabou o ditado.
    threading.Thread(target=lambda: (sys.stdin.read(), ff.kill()), daemon=True).start()
    return ff


def abrir_ffmpeg(alvo):
    """No Windows: devolve (ffmpeg, teste), ou None sem microfone."""
    teste = os.path.isfile(alvo)
    if teste:
        entrada = ['-re', '-i', alvo]              # arquivo no ritmo da fala
    else:
        alvo = escolher(alvo)
        if not alvo:
            diga('#erro nenhum microfone encontrado')
            return None
        entrada = ['-f', 'dshow', '-audio_buffer_size', '50', '-i', 'audio=' + alvo]
    diga('#microfone ' + alvo)
    ff = subprocess.Popen(
        ['ffmpeg', '-hide_banner', '-loglevel', 'error', *entrada,
         '-ar', str(TAXA), '-ac', '1', '-f', 's16le', '-'],
        stdout=subprocess.PIPE, stdin=subprocess.DEVNULL, creationflags=SEM_JANELA)
    if not teste:
        # Quem chamou fechou a entrada: acabou o ditado.
        threading.Thread(target=lambda: (sys.stdin.read(), ff.kill()), daemon=True).start()
    return ff, teste


def main():
    alvo = sys.argv[1] if len(sys.argv) > 1 else ''
    ff = None
    if MAC or LINUX:
        try:
            if LINUX and not os.path.isfile(alvo):
                ff, teste = abrir_linux(alvo), False
                ler = lambda: ff.stdout.read(BLOCO * 2)
            else:
                ler = abrir_mac(alvo)
        except Exception as erro:
            diga('#erro não abri o microfone: ' + str(erro))
            return
    else:
        aberto = abrir_ffmpeg(alvo)
        if not aberto:
            return
        ff, teste = aberto
        ler = lambda: ff.stdout.read(BLOCO * 2)
    fila = queue.Queue()
    trabalho = threading.Thread(target=transcritor, args=(fila,))
    trabalho.start()

    antes, fala, calado = [], None, 0
    fundo, vistos, estourados = collections.deque(maxlen=300), 0, 0    # 9 s de volume
    while len(dados := ler()) == BLOCO * 2:
        bloco = array.array('h', dados)
        fundo.append(volume(bloco))
        alto = fundo[-1] > limiar_do(fundo)
        if LINUX and vistos < 100:
            vistos += 1
            estourados += max(bloco) >= 32700 or min(bloco) <= -32700
            if vistos == 100 and estourados > 50:
                diga('#erro o microfone está estourando. Baixe o volume de entrada nas '
                     'configurações de som (uns 20%) e ligue o ditado de novo.')
        if fala is None:
            antes = (antes + [bloco])[-ANTES:]
            if alto:
                fala, calado = antes, 0
            continue
        fala.append(bloco)
        calado = 0 if alto else calado + 1
        if calado >= PAUSA or len(fala) >= LIMITE:
            fila.put(wav(fala))
            antes, fala = [], None
    if fala:
        fila.put(wav(fala))
    fila.put(None)
    trabalho.join()
    if ff and ff.poll() not in (None, 0, -9) and not teste and (LINUX or ff.returncode != 1):
        diga('#erro o microfone parou (%s saiu com %s)' % (os.path.basename(ff.args[0]), ff.returncode))


if __name__ == '__main__':
    main()
