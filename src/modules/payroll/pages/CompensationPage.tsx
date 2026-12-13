import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Wallet } from 'lucide-react';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { Card, EmptyState, Field, PageHeader, SearchInput, Select } from '@/components/ui';

/** Pick an employee, then set the CTC and see the monthly and annual breakdown on the salary page. */
export default function CompensationPage() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const people = useEmployeeOptions({ q: q || undefined });
  return (
    <div>
      <PageHeader title="Compensation" subtitle="Set an employee's annual CTC and see the monthly and annual breakdown." />
      <Card>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Search">
            <SearchInput value={q} onChange={setQ} placeholder="Name or employee ID" />
          </Field>
          <Field label="Employee" htmlFor="cmp-emp">
            <Select id="cmp-emp" placeholder="Select employee" value="" onChange={(e) => e.target.value && navigate(`/payroll/employees/${e.target.value}/salary`)} options={employeeOptions(people.data)} />
          </Field>
        </div>
        <EmptyState icon={Wallet} title="Choose an employee" description="Their current salary, breakdown and revision history open here." />
      </Card>
    </div>
  );
}
