import {
  hasSheet,
  SHEET_FIGURES,
  SHEET_HAIRS,
  SHEET_LABELS,
  SHEET_OUTFITS,
  type SheetChoice,
} from '@green-fruit/shared';
import { Button } from '../ui/Button.tsx';
import { Segmented } from '../ui/Field.tsx';
import { Popover } from '../ui/Popover.tsx';
import { sheetUrl } from './sheets.ts';

/** 底图决定身材、衣服的长短和头发的轮廓，出来的图跟着它走。平时自动选，也可以自己换。 */
export function SheetPicker({
  sheet,
  isPicked,
  onPick,
}: {
  sheet: SheetChoice;
  isPicked: boolean;
  /** null 是改回自动的。 */
  onPick: (sheet: SheetChoice | null) => void;
}) {
  const pick = (part: Partial<SheetChoice>) => {
    const next = { ...sheet, ...part };
    onPick(hasSheet(next) ? next : { ...next, outfit: 'coat' });
  };
  const { figure, outfit, hair } = SHEET_LABELS;
  return (
    <div className="sheet-choice">
      <img src={sheetUrl(sheet)} alt="现在的底图" width={1800} height={1200} />
      <div>
        <p>
          照着这张底图画
          <span className="muted">
            {[figure[sheet.figure], outfit[sheet.outfit], hair[sheet.hair]].join('，')}
            {isPicked ? '，你选的' : '，自动选的'}
          </span>
        </p>
        <Popover
          title="底图"
          trigger={
            <Button size="small" aria-label="换一个底图">
              换一个
            </Button>
          }
        >
          <div className="sheet-picker">
            <img src={sheetUrl(sheet)} alt="" width={1800} height={1200} />
            <p className="hint">身材、衣服的长短和头发的轮廓照着它画，请选最像的。</p>
            <Segmented
              label="谁"
              value={sheet.figure}
              options={SHEET_FIGURES.map((value) => ({ value, label: figure[value] }))}
              onChange={(value) => pick({ figure: value })}
            />
            <Segmented
              label="衣服"
              value={sheet.outfit}
              options={SHEET_OUTFITS.filter((value) => hasSheet({ ...sheet, outfit: value })).map(
                (value) => ({ value, label: outfit[value] }),
              )}
              onChange={(value) => pick({ outfit: value })}
            />
            <Segmented
              label="头发"
              value={sheet.hair}
              options={SHEET_HAIRS.map((value) => ({ value, label: hair[value] }))}
              onChange={(value) => pick({ hair: value })}
            />
            {isPicked && (
              <Button size="small" onClick={() => onPick(null)}>
                改回自动选的
              </Button>
            )}
          </div>
        </Popover>
      </div>
    </div>
  );
}
