/** Starter text for new HR letter templates (plain text; a blank line starts a new paragraph). */
const HEAD = `Ref: {{letter.reference}}
Date: {{today}}

{{employee.name}}
{{employee.designation}}, {{employee.department}}
Employee code: {{employee.code}}`;

const SIGN = `For {{org.name}}

Authorised signatory`;

export const LETTER_STARTERS: Record<string, { name: string; body: string }> = {
  increment_letter: {
    name: 'Increment letter',
    body: `${HEAD}

<b>Subject: Revision of salary</b>

Dear {{employee.name}},

We are pleased to inform you that, in recognition of your performance and contribution, your annual cost to company (CTC) has been revised from {{letter.old_ctc}} to {{letter.new_ctc}} with effect from {{letter.effective_date}}.

All other terms and conditions of your employment remain unchanged. We appreciate your efforts and look forward to your continued contribution.

${SIGN}`,
  },
  promotion_letter: {
    name: 'Promotion letter',
    body: `${HEAD}

<b>Subject: Promotion</b>

Dear {{employee.name}},

We are happy to inform you that you have been promoted from {{employee.designation}} to {{letter.new_designation}} with effect from {{letter.effective_date}}.

Your revised annual cost to company (CTC) will be {{letter.new_ctc}}. All other terms of your employment remain the same.

Congratulations, and we wish you continued success in your new role.

${SIGN}`,
  },
  relieving_letter: {
    name: 'Relieving letter',
    body: `${HEAD}

<b>Subject: Relieving letter</b>

Dear {{employee.name}},

This is to confirm that your resignation has been accepted and you are relieved from the services of {{org.name}} at the close of business on {{letter.last_working_day}}.

You joined us on {{employee.date_of_joining}} and last worked as {{employee.designation}} in the {{employee.department}} department. Your full and final settlement will be processed as per company policy.

We thank you for your contribution and wish you the very best for the future.

${SIGN}`,
  },
  warning_letter: {
    name: 'Warning letter',
    body: `${HEAD}

<b>Subject: Warning</b>

Dear {{employee.name}},

It has been brought to our notice that {{letter.reason}}. This is not in line with the standards of conduct expected from every employee of {{org.name}}.

You are hereby warned to avoid any such behaviour in future. Any repetition may lead to further disciplinary action as per company policy.

Please treat this matter seriously.

${SIGN}`,
  },
  experience_certificate: {
    name: 'Experience letter',
    body: `Ref: {{letter.reference}}
Date: {{today}}

<b>TO WHOM IT MAY CONCERN</b>

This is to certify that {{employee.name}} (employee code {{employee.code}}) worked with {{org.name}} from {{employee.date_of_joining}} to {{letter.last_working_day}}.

During this period {{employee.first_name}} worked as {{employee.designation}} in the {{employee.department}} department. We found {{employee.first_name}} sincere, hardworking and reliable.

We wish {{employee.first_name}} all the best for the future.

${SIGN}`,
  },
  termination_letter: {
    name: 'Termination letter',
    body: `${HEAD}

<b>Subject: Termination of employment</b>

Dear {{employee.name}},

This is to inform you that your employment with {{org.name}} is terminated with effect from {{letter.effective_date}} for the following reason: {{letter.reason}}.

Your last working day will be {{letter.last_working_day}}. Please return all company property and complete the exit formalities. Your dues will be settled as per company policy.

${SIGN}`,
  },
  other_letter: {
    name: 'Letter',
    body: `${HEAD}

<b>Subject: </b>

Dear {{employee.name}},

{{letter.reason}}

${SIGN}`,
  },
};

/** letter.* fields people type when they generate a letter. */
export const LETTER_FIELD_LABEL: Record<string, string> = {
  effective_date: 'Effective date',
  new_designation: 'New designation',
  old_ctc: 'Current CTC',
  new_ctc: 'Revised CTC',
  reason: 'Reason / details',
  last_working_day: 'Last working day',
  reference: 'Letter reference no.',
};

export const DATE_FIELDS = new Set(['effective_date', 'last_working_day']);

/** letter.x fields used in a template body, in order of first use. */
export function letterFieldsIn(body?: string | null) {
  const out: string[] = [];
  for (const m of (body ?? '').matchAll(/\{\{\s*letter\.([a-z0-9_]+)\s*\}\}/gi)) {
    const k = m[1]!.toLowerCase();
    if (!out.includes(k)) out.push(k);
  }
  return out;
}
