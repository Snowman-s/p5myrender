/** 画像ファイルのドラッグ&ドロップ(F-IO-6): 貼り付けと同じく、新規レイヤーとして左上に置く */
import { toast } from '../ui/toast';
import type { Commands } from '../ui/commands';

const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

export function installFileDrop(commands: Commands) {
  // 受け付けないと、ブラウザがドロップされたファイルを開いて、描いている絵が消えてしまう
  let depth = 0;
  const setHighlight = (on: boolean) => document.body.classList.toggle('file-dragging', on);

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    setHighlight(true);
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--depth <= 0) {
      depth = 0;
      setHighlight(false);
    }
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    setHighlight(false);
    if (document.querySelector('dialog[open]')) return;
    const files = [...e.dataTransfer!.files];
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length === 0) {
      toast('ドロップできるのは画像ファイルです');
      return;
    }
    // 順に貼り付けるので、最後のファイルが一番上のレイヤーになる
    void (async () => {
      for (const file of images) await commands.pasteImage(file);
      if (images.length < files.length) toast(`画像ではない ${files.length - images.length} 件は無視しました`);
    })();
  });
}
