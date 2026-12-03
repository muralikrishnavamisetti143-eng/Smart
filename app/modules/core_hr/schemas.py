from __future__ import annotations

import datetime as dt

from pydantic import BaseModel, EmailStr, Field

EMPLOYMENT_TYPES = ("permanent", "contract", "visiting_consultant", "locum", "intern", "trainee", "outsourced")
LIFECYCLE_STATES = ("pre_boarding", "probation", "confirmed", "on_notice", "suspended", "separated")
EMPLOYED_STATES = ("probation", "confirmed", "on_notice", "suspended")


class EmergencyContact(BaseModel):
    name: str
    relationship: str | None = None
    phone: str


class AddressIn(BaseModel):
    line1: str
    line2: str | None = None
    city: str | None = None
    state: str | None = None
    postal_code: str | None = None
    country: str = "IN"


class IdentityIn(BaseModel):
    title: str | None = None
    first_name: str = Field(..., min_length=1)
    middle_name: str | None = None
    last_name: str | None = None
    dob: dt.date
    gender: str = Field(..., pattern="^(male|female|other|undisclosed)$")
    blood_group: str | None = None
    nationality: str | None = "IN"
    marital_status: str | None = None
    national_id: str | None = Field(None, description="Encrypted at rest, masked on read")
    photo_file_id: str | None = None


class ContactIn(BaseModel):
    personal_phone: str | None = None
    official_phone: str | None = None
    personal_email: EmailStr | None = None
    official_email: EmailStr | None = None
    present_address: AddressIn | None = None
    permanent_address: AddressIn | None = None
    emergency: list[EmergencyContact] = Field(default_factory=list)


class EmploymentIn(BaseModel):
    facility_id: str
    department_id: str
    designation_id: str
    grade_id: str
    type: str = Field(..., description=f"one of {EMPLOYMENT_TYPES}")
    doj: dt.date
    manager_id: str | None = None
    work_location: str | None = None
    probation_months: int | None = Field(None, ge=0, le=24)
    notice_days: int | None = Field(None, ge=0, le=365)
    cost_center: str | None = None


class ClinicalIn(BaseModel):
    registration_no: str | None = None
    council: str | None = None
    specialisation: str | None = None
    qualifications: list[dict] = Field(default_factory=list)


class StatutoryIn(BaseModel):
    pan: str | None = None
    uan: str | None = None
    pf_no: str | None = None
    esi_no: str | None = None
    tax_regime: str | None = None


class EmployeeCreate(BaseModel):
    identity: IdentityIn
    contact: ContactIn
    employment: EmploymentIn
    clinical: ClinicalIn | None = None
    statutory: StatutoryIn | None = None
    custom_fields: dict = Field(default_factory=dict)
    override_duplicate_reason: str | None = Field(None, description="Required to proceed past a fuzzy duplicate warning")
    rehire_of: str | None = None


class EmployeePatch(BaseModel):
    identity: dict | None = None
    contact: dict | None = None
    employment: dict | None = None
    clinical: dict | None = None
    statutory: dict | None = None
    custom_fields: dict | None = None
    version: int | None = None


class LifecycleIn(BaseModel):
    action: str = Field(..., description="confirm | extend_probation | transfer | promote | suspend | reinstate | resign | "
                                         "exit_complete | terminate | rehire")
    effective_date: dt.date
    reason: str = Field(..., min_length=3)
    facility_id: str | None = None
    department_id: str | None = None
    manager_id: str | None = None
    designation_id: str | None = None
    grade_id: str | None = None
    probation_end: dt.date | None = None
    last_working_day: dt.date | None = None


class ChangeRequestIn(BaseModel):
    changes: dict = Field(..., description='Dotted personal fields, e.g. {"contact.present_address": {...}}')
    reason: str | None = None


class DocumentVerifyIn(BaseModel):
    decision: str = Field(..., pattern="^(verified|rejected|reupload_required)$")
    remarks: str | None = None


class CredentialIn(BaseModel):
    type: str = Field(..., pattern="^(registration|licence|certification|training|qualification)$")
    name: str
    issuing_body: str | None = None
    number: str | None = None
    issue_date: dt.date | None = None
    expiry_date: dt.date | None = None
    evidence_document_id: str | None = None
    mandatory: bool = False
    blocking: bool = Field(False, description="If expired, blocks clinical rostering (fitness-to-work gate)")
    remarks: str | None = None


class CredentialVerifyIn(BaseModel):
    decision: str = Field(..., pattern="^(verified|rejected)$")
    remarks: str | None = None
    primary_source_confirmed: bool = False
