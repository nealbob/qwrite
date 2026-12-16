/**
 * Double-buffered sandboxed iframe for HTML and Reveal.js slide proofs.
 *
 * Keeps the previous HTML proof visible while the new proof loads in a second hidden iframe,
 * then swaps them atomically on `onLoad` so auto-refresh never flashes blank.
 */
import { useEffect, useState } from 'react';

interface HtmlProofViewerProps {
  src: string;
  title: string;
}

export function HtmlProofViewer({ src, title }: HtmlProofViewerProps) {
  const [shown, setShown] = useState<string>(src);
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (src === shown) {
      setPending(null);
    } else {
      setPending(src);
    }
  }, [src, shown]);

  const commit = (loadedSrc: string) => {
    setShown(loadedSrc);
    setPending((cur) => (cur === loadedSrc ? null : cur));
  };

  return (
    <div className="qw-proof-html-stack">
      <iframe
        key={shown}
        className="qw-proof-frame"
        src={shown}
        title={title}
        sandbox="allow-scripts allow-popups allow-forms"
      />
      {pending && pending !== shown && (
        <iframe
          key={pending}
          className="qw-proof-frame qw-proof-frame-staging"
          src={pending}
          title={title}
          aria-hidden
          sandbox="allow-scripts allow-popups allow-forms"
          onLoad={() => commit(pending)}
          onError={() => commit(pending)}
        />
      )}
    </div>
  );
}
