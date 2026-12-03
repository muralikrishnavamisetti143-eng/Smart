import { useSearchParams } from 'react-router-dom';
import { PageHeader, Tabs } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { CoverageRulesTab } from '../components/CoverageRulesTab';
import { FatigueRulesTab } from '../components/FatigueRulesTab';
import { RotationPatternsTab } from '../components/RotationPatternsTab';
import { ShiftTemplatesTab } from '../components/ShiftTemplatesTab';

export function ShiftRulesPage() {
  const { can } = usePermissions();
  const [sp, setSp] = useSearchParams();
  const tabs = [
    { key: 'shifts', label: 'Shift templates', hidden: !can('shift.manage') },
    { key: 'coverage', label: 'Coverage rules', hidden: !can(['roster.rules.manage', 'roster.view']) },
    { key: 'fatigue', label: 'Fatigue rules', hidden: !can(['roster.rules.manage', 'roster.view']) },
    { key: 'rotation', label: 'Rotation patterns', hidden: !can(['roster.rules.manage', 'roster.view']) },
  ];
  const visible = tabs.filter((t) => !t.hidden);
  const tab = visible.some((t) => t.key === sp.get('tab')) ? sp.get('tab')! : visible[0]?.key ?? 'coverage';
  return (
    <div>
      <PageHeader title="Shifts & rules" subtitle="Shift templates, coverage minimums, fatigue limits and rotation patterns that drive every roster." />
      <Tabs className="mb-5" tabs={tabs} value={tab} onChange={(k) => setSp({ tab: k }, { replace: true })} />
      {tab === 'shifts' && <ShiftTemplatesTab />}
      {tab === 'coverage' && <CoverageRulesTab />}
      {tab === 'fatigue' && <FatigueRulesTab />}
      {tab === 'rotation' && <RotationPatternsTab />}
    </div>
  );
}
