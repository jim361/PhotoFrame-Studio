import { useLayoutEffect, useRef, useState } from 'react';
import { dialogKeyDown } from './useDialogHistory';
import './draft-close.css';

type Props = {
  title: string;
  description: string;
  busy: boolean;
  close: () => void;
  apply: () => void;
};

export function useDraftClose(changed: boolean, props: Props) {
  const [confirming, setConfirming] = useState(false);
  return {
    requestClose() {
      if (changed) setConfirming(true);
      else props.close();
    },
    confirmation: confirming && <DraftCloseDialog {...props} resume={() => setConfirming(false)} />,
  };
}

function DraftCloseDialog({ title, description, busy, close, apply, resume }: Props & { resume: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return <dialog ref={ref} className="draft-close" role="alertdialog" aria-labelledby="draft-close-title"
    aria-describedby="draft-close-description" onKeyDown={event => dialogKeyDown(event)}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); resume(); }}>
    <h2 id="draft-close-title">{title}</h2>
    <p id="draft-close-description" role="status">{busy ? '처리가 끝나면 적용할 수 있습니다.' : description}</p>
    <div>
      <button type="button" onClick={resume}>계속 편집</button>
      <button type="button" onClick={close}>버리기</button>
      <button type="button" disabled={busy} onClick={() => { resume(); apply(); }}>적용</button>
    </div>
  </dialog>;
}
