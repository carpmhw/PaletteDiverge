import { canonicalJson } from '@palettediverge/color-engine';
import type { IntegrationProfile, Mode } from '@palettediverge/palette-schema';
import type { ExternalLimits } from '@palettediverge/palette-schema/workspace';
import { useExplorerLocale } from './locale.ts';
import { batchProject, currentProject } from './snapshot.ts';
import type { Generation } from './snapshot.ts';
import type { Attribution } from './color-dataset.tsx';

const settingLabels = {
  mode: 'Theme mode', pairing: 'Pairing', seed: 'Seed', candidates: 'Candidates', count: 'Results', harmony: 'Harmony',
  locks: 'Locked colors', anchors: 'Reference colors', integration: 'Project settings', styleProfile: 'Style targets',
} as const;
// 送出前的請求；欄位可能尚未填妥，因此只要求形狀相近，由 Worker 做正式驗證。
export type PendingRequest = Partial<Record<keyof typeof settingLabels, unknown>>;

// 比較目前設定與產生這批結果的請求；歷史排除只比較是否啟用。
// 專案設定以識別比較，待補回的檔案也算目前設定，差異因此不會在補回後才消失或出現。
// 文件的風格目標沒有保存批次識別：目前也有目標時不誤報，目前沒有則確定不同，須列出；仍待補回時另有說明，不重複列。
export function pendingChanges(current: PendingRequest, excludeRejected: boolean, generation: Generation, requirements: ExternalLimits, project?: ExternalLimits['project']) {
  const { request, omitted = [] } = generation;
  const usedProject = batchProject(request, generation.project);
  const used: PendingRequest = request;
  // 請求中的色碼一律小寫；只對鎖色正規化，避免把大小寫當成變更。
  const comparable = (key: keyof typeof settingLabels, value: unknown) => {
    const json = canonicalJson(value ?? null);
    return key === 'locks' || key === 'anchors' ? json.toLowerCase() : json;
  };
  return [
    ...(Object.keys(settingLabels) as (keyof typeof settingLabels)[]).filter((key) => key === 'integration'
      ? usedProject === 'unknown' ? !project : usedProject?.hash !== project?.hash
      : (omitted as string[]).includes(key) ? !current[key] && !requirements.design
      : comparable(key, current[key]) !== comparable(key, used[key])).map((key) => settingLabels[key]),
    ...(excludeRejected !== (omitted.includes('exclude') || Boolean(request.exclude)) ? ['Exclude rejected history'] : []),
  ];
}

// 摘要與明細只比對實際請求，附加的候選和未套用的圖片草稿不代表生成批次。
export function ActiveLimits({ locks, integration, excludeRejected, request, generation, requirements, documentLoaded, onClearProject, onClearDesign,
  defaults, attribution, onRemoveAnchors, onChoose }: {
  locks: [string, string][]; integration?: IntegrationProfile; excludeRejected: boolean; generation?: Generation;
  request: PendingRequest & { candidates: number; harmony: string; anchors?: string[] };
  defaults: { candidates: number; harmony: string }; attribution?: Attribution; onRemoveAnchors: () => void;
  onChoose: (key: keyof ExternalLimits) => void;
  requirements: ExternalLimits; documentLoaded: boolean; onClearProject: () => void; onClearDesign: () => void;
}) {
  const { locale, text } = useExplorerLocale();
  const colon = locale === 'zh-TW' ? '：' : ': ';
  const separator = locale === 'zh-TW' ? '、' : ', ';
  const modeNames = (modes: Mode[]) => modes.map((mode) => text(mode === 'dark' ? 'Dark' : 'Light')).join(separator);
  const anchors = request.anchors ?? [];
  const customCandidates = request.candidates !== defaults.candidates && Number.isFinite(request.candidates);
  const customHarmony = request.harmony !== defaults.harmony;
  const items = [
    ...(locks.length > 0 ? [<li key="locks"><strong>{text('Locked colors')}</strong>{colon}<code translate="no">{locks.map(([role, hex]) => `${role} ${hex}`).join(', ')}</code></li>] : []),
    ...(integration ? [<li key="project"><strong>{text('Project rules')}</strong>{colon}{modeNames(Object.keys(integration.modes) as Mode[])}</li>] : []),
    ...(request.styleProfile ? [<li key="style"><strong>{text('Style targets')}</strong>{colon}{text('Active')}</li>] : []),
    ...(excludeRejected ? [<li key="history"><strong>{text('Rejected history')}</strong>{colon}{text('Excluded, using decisions in History')}</li>] : []),
  ];
  // 還有限制待補時不說「沒有限制」，以免誤以為可以直接生成。
  const limitsMissing = Boolean(requirements.project || requirements.design);
  const project = currentProject(requirements, integration);
  const pending = generation ? pendingChanges(request, excludeRejected, generation, requirements, project) : [];
  // 還缺檔案時先請使用者補回；補回後才說明無法核對，避免同時要求補檔與重新生成。
  const projectUnknown = integration && !requirements.project && generation && batchProject(generation.request, generation.project) === 'unknown';
  return <section className="active-limits" aria-labelledby="active-limits-title">
    <details>
      <summary>
        <strong id="active-limits-title">{text('Active limits')}</strong>
        {customCandidates && <> · {text('Candidates')}{colon}{request.candidates}</>}
        {customHarmony && <> · {text(request.harmony)}</>}
        {locks.length > 0 && <> · {text('Locked colors')}{colon}{locks.length}</>}
        {integration && <> · {text('Project rules')}</>}
        {excludeRejected && <> · {text('Rejected history')}</>}
        {Boolean(request.styleProfile) && <> · {text('Style targets')}</>}
        {anchors.length > 0 && <> · {text('Reference colors')}{colon}{anchors.length} <span className="limit-colors" aria-hidden="true">
          {anchors.map((hex, index) => <span key={index} data-swatch="" style={{ backgroundColor: hex }} />)}
        </span></>}
        {!items.length && !anchors.length && !limitsMissing && !customCandidates && !customHarmony && <> · {text('No limits are active.')}</>}
        <span role="status">{pending.length > 0 && <strong> · {text('Pending generation')}</strong>}</span>
      </summary>
      {items.length > 0 && <ul>{items}</ul>}
      {anchors.length > 0 && <div className="actions">
        <code translate="no">{anchors.join(', ')}</code>
        <button type="button" onClick={onRemoveAnchors}>{text('Remove anchors')}</button>
      </div>}
      {/* 文件可能只提供鎖色而沒有參考色，仍要保留來源與授權。 */}
      {attribution && <p className="metadata">{text('Applied dataset:')} {text('Source:')} {attribution.source} · {text('License:')} {attribution.license}</p>}
      <p>{text('Candidates')}{colon}{Number.isFinite(request.candidates) ? request.candidates : '—'} · {text('Harmony')}{colon}{text(request.harmony)}</p>
      {generation && <p>{text('Generated batch')} · {text('Seed')}{colon}<code translate="no">{generation.request.seed}</code> · {text('Results')}{colon}{generation.count}/{generation.request.count}</p>}
      {pending.length > 0 && <p>{text('Not applied to these palettes yet')}{colon}{pending.map(text).join(separator)}</p>}
    </details>
    {projectUnknown && <p>{text('This snapshot does not record which project settings these palettes used, so they may differ from the current ones. Generate again to apply the current settings.')}</p>}
    {limitsMissing && <div id="limit-requirements" className="limit-requirements">
      {requirements.project && <div>
        <p><strong>{text('Load the project settings used by this snapshot')} ({modeNames(requirements.project.modes)})</strong>{locale === 'zh-TW' ? '。' : '. '}
          {text(integration ? 'The loaded file is different from the one used by this snapshot.' : 'Generation is paused so the original limits are not skipped.')}</p>
        <button type="button" onClick={() => onChoose('project')}>{text('Choose project settings')}</button>{' '}
        <button type="button" onClick={onClearProject}>{text(integration ? 'Continue with the loaded project settings' : 'Continue without project settings')}</button>
      </div>}
      {requirements.design && <div>
        <p><strong>{text('Import the DESIGN.md used by this snapshot again')}</strong>{locale === 'zh-TW' ? '。' : '. '}
          {text(documentLoaded ? 'The imported style targets are different from the ones used by this snapshot.' : 'Its style targets were not stored.')}</p>
        <button type="button" onClick={() => onChoose('design')}>{text('Choose DESIGN.md')}</button>{' '}
        <button type="button" onClick={onClearDesign}>{text(documentLoaded ? 'Continue with the imported document' : 'Continue without document targets')}</button>
      </div>}
    </div>}
  </section>;
}
