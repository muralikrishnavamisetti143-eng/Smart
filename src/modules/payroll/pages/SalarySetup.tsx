import { useSearchParams } from 'react-router-dom';
import { PageHeader, Tabs } from '@/components/ui';
import { ComponentsTab } from '../components/ComponentsTab';
import { EmployeeSalariesTab, StructuresTab } from '../components/StructuresTab';

export default function SalarySetup({ initialTab = 'components' }: { initialTab?: string }) {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? initialTab;
  return (
    <div>
      <PageHeader title="Salary setup" subtitle="Components, structures by grade/facility, and employee salary assignments. Changes are versioned and audited." />
      <Tabs
        className="mb-5"
        value={tab}
        onChange={(t) => setSp({ tab: t }, { replace: true })}
        tabs={[
          { key: 'components', label: 'Components' },
          { key: 'structures', label: 'Structures' },
          { key: 'employees', label: 'Employee salaries' },
        ]}
      />
      {tab === 'components' && <ComponentsTab />}
      {tab === 'structures' && <StructuresTab />}
      {tab === 'employees' && <EmployeeSalariesTab />}
    </div>
  );
}
