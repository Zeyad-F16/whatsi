import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import first from '../../assets/khatwa/letterhead-first.jpg';
import inner from '../../assets/khatwa/letterhead.jpg';

/** قطعة من التقرير مبتتقسمش على صفحتين. head: راس الجدول، بيتكرر لو الجدول كمّل في صفحة تانية. */
export type Block = {
  node: ReactNode; gap?: number;
  /** ميتسابش لوحده في آخر الصفحة، زي العنوان. */
  keep?: boolean;
  newPage?: boolean;
  head?: ReactNode; group?: string;
  /** اسم السيلز اللي الصفحة عنه، بيتكتب تحت. */
  section?: string;
  /** علامة بيوصلها PageLink. */
  id?: string;
};
type Placed = { block: Block; head: boolean; top: number };

// مقاسات A4 على 96 نقطة، والمساحة الفاضية في ورق خطوة الرسمي.
const TOP = 112;
const BOTTOM = { first: 932, inner: 1050 };

const PagesContext = createContext<Record<string, number>>({});
/** رقم الصفحة اللي فيها العلامة، وبيودّي ليها على الشاشة وجوه ملف الـ PDF. */
export function PageLink({ to }: { to: string }) {
  const page = useContext(PagesContext)[to];
  return page ? <a href={`#${to}`} className="font-medium text-report-blue tabular-nums underline-offset-4 hover:underline">{page}</a> : null;
}

export function Paper({ blocks, footer, onReady }: { blocks: Block[]; footer: string; onReady: (pages: number) => void }) {
  const probe = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<{ blocks: Block[]; pages: Placed[][] } | null>(null);

  useLayoutEffect(() => {
    let live = true;
    // المقاسات بتتغير لما الخط يحمّل، فبنستناه.
    void Promise.all([400, 500, 600, 700].map((w) => document.fonts.load(`${w} 14px "Graphik Arabic"`, 'خطوة 123'))).then(() => {
      if (!live || !probe.current) return;
      const size = [...probe.current.children].map((el) => ({ head: (el.children[0] as HTMLElement).offsetHeight, body: (el.children[1] as HTMLElement).offsetHeight }));
      const out: Placed[][] = [[]];
      let y = TOP;
      blocks.forEach((block, i) => {
        const limit = () => (out.length === 1 ? BOTTOM.first : BOTTOM.inner);
        const page = () => out[out.length - 1];
        const starts = () => !page().length || !block.group || page()[page().length - 1].block.group !== block.group;
        const height = () => (starts() ? size[i].head : 0) + size[i].body;
        // العنوان بيتحرك مع أول قطعة بعده.
        let need = height();
        for (let j = i; blocks[j]?.keep && blocks[j + 1]; j++) need += (blocks[j + 1].gap ?? 0) + size[j + 1].head + size[j + 1].body;
        if (page().length && (block.newPage || y + (block.gap ?? 0) + need > limit())) { out.push([]); y = TOP; }
        const top = page().length ? block.gap ?? 0 : 0;
        const head = !!block.head && starts();
        y += top + height();
        page().push({ block, head, top });
      });
      setPlaced({ blocks, pages: out });
      onReady(out.length);
    });
    return () => { live = false; };
  }, [blocks, onReady]);

  // القياس محتاج كل القطع مرة واحدة بس، وبعدها بتتشال.
  const measured = placed?.blocks === blocks;
  const pages = placed?.pages ?? [];
  const index: Record<string, number> = {};
  pages.forEach((page, i) => page.forEach(({ block }) => { if (block.id) index[block.id] = i + 1; }));

  return (
    <PagesContext value={index}>
      {!measured && (
        <div ref={probe} aria-hidden="true" inert className="pointer-events-none invisible absolute top-0 w-report print:hidden">
          {blocks.map((b, i) => <div key={i}><div className="flow-root">{b.head}</div><div className="flow-root">{b.node}</div></div>)}
        </div>
      )}
      {pages.map((page, i) => (
        <section key={i} aria-label={`صفحة ${i + 1} من ${pages.length}`} className="report-page relative h-[297mm] w-[210mm] overflow-hidden bg-surface break-after-page last:break-after-auto print:shadow-none shadow-pop">
          <img src={i ? inner : first} alt={i ? '' : 'خطوة'} className="absolute inset-0 size-full" />
          <div className="absolute inset-x-0 mx-auto w-report" style={{ top: TOP }}>
            {page.map(({ block, head, top }, j) => <div key={j} id={block.id} className="scroll-mt-48" style={{ marginTop: top }}>{head && block.head}{block.node}</div>)}
          </div>
          <p className="absolute start-12 bottom-9 text-xs text-report-muted">
            صفحة <span className="font-medium text-report-ink tabular-nums">{i + 1}</span> من {pages.length}<span className="mx-2 text-report-line">|</span>{page[0]?.block.section && <>{page[0].block.section}<span className="mx-2 text-report-line">|</span></>}{footer}
          </p>
        </section>
      ))}
    </PagesContext>
  );
}
