import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Field, FormGrid, Input, Modal } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { orgApi } from '@/modules/admin/api';

/** Inline "add work location" from the employee form (same call as Company Settings → Work Locations). */
export function FacilityQuickAdd({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: (id: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const f = await orgApi.createFacility({ name: name.trim(), code: code.trim().toUpperCase(), type: 'hospital', address: address.trim() || undefined, timezone: 'Asia/Kolkata', status: 'active' });
      await qc.invalidateQueries({ queryKey: ['org'] });
      onSaved(f.id);
      setName('');
      setCode('');
      setAddress('');
      onClose();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add work location"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={saving} disabled={name.trim().length < 2 || !/^[A-Za-z0-9_-]{2,12}$/.test(code.trim())} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      {error && (
        <Alert tone="red" className="mb-3">
          {error}
        </Alert>
      )}
      <FormGrid>
        <Field label="Name" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label="Code" required hint="2–12 letters or digits, e.g. BLR1">
          <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={12} />
        </Field>
        <Field label="Address" className="sm:col-span-2" hint="More details (geo-fence, timings) under Company Settings → Work Locations.">
          <Input value={address} onChange={(e) => setAddress(e.target.value)} />
        </Field>
      </FormGrid>
    </Modal>
  );
}
