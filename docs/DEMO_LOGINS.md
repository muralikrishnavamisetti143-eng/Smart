# Demo logins (backend demo data)

All 31 accounts use the password **`Demo@123`**. Sign in with the username (or the email).
Created by `Backend: python -m app.seed_demo`. The backend allows 10 sign-in attempts per minute per client.
CGH = City General Hospital · NWC = Northside Women & Child Centre · WFC = Whitefield Clinic.

## SaaS logins
| Username | Level | Company | What to look at |
|---|---|---|---|
| superadmin | Super Admin | all | Companies, plans, payments, requests |
| admin | Company Admin | City Care Hospitals (Enterprise) | Every module, Company Settings, Access Rules |
| sunriseadmin | Company Admin | Sunrise Clinic (Starter) | Only the modules in the plan |
| sunrisehr | HR Manager | Sunrise Clinic | HR inside a small plan |
| sunrisestaff, sunriseramesh | Employee | Sunrise Clinic | No reports, cannot raise tickets (set by the company) |

The 31 accounts below belong to City Care Hospitals.

## Role logins (one per role)
| Username | Name | Code | Role | Designation | Department | Facility |
|---|---|---|---|---|---|---|
| admin | Sanjay Gupta | CGH-0007 | Company Admin | IT Manager | Information Technology | CGH |
| hr | Ananya Rao | CGH-0001 | HR Manager | HR Manager | Human Resources | CGH |
| hrexec | Kavya Sharma | CGH-0010 | HR Executive | HR Executive | Human Resources | CGH |
| payroll | Rahul Kapoor | CGH-0006 | Payroll Officer (maker) | Payroll Officer | Finance & Payroll | CGH |
| finance | — (no employee record) | — | Finance Approver (checker) | — | — | — |
| head | Meera Iyer | CGH-0004 | Department Head + Nurse | Nursing Superintendent | Intensive Care Unit | CGH |
| doctor | Farah Siddiqui | CGH-0003 | Doctor | Consultant | Emergency | CGH |
| nurse | Priya Nair | CGH-0008 | Nurse | Staff Nurse | Intensive Care Unit | CGH |
| tech | Deepa Kulkarni | CGH-0013 | Technician | Lab Technician | Laboratory | CGH |
| staff | Ravi Shankar | CGH-0014 | General Employee | Housekeeping Attendant | Housekeeping | CGH |

## Other staff (username = first name)
| Username | Name | Code | Role | Designation | Department | Facility | Status |
|---|---|---|---|---|---|---|---|
| vikram | Vikram Menon | CGH-0002 | Doctor | Chief Medical Officer | Operation Theatre | CGH | Confirmed |
| joseph | Joseph Mathew | CGH-0005 | Nurse | Charge Nurse | General Ward | CGH | Confirmed |
| arjun | Arjun Reddy | CGH-0009 | Doctor | Resident Medical Officer | Emergency | CGH | Confirmed |
| lakshmi | Lakshmi Pillai | CGH-0011 | Nurse | Staff Nurse | Intensive Care Unit | CGH | Confirmed |
| imran | Imran Khan | CGH-0012 | Technician | Radiographer | Radiology | CGH | Confirmed |
| sunita | Sunita Das | CGH-0015 | Nurse | Staff Nurse | Intensive Care Unit | CGH | Probation |
| mohammed | Mohammed Ali | CGH-0016 | General Employee | Security Guard | Security | CGH | Confirmed |
| neha | Neha Joshi | CGH-0017 | Nurse | Staff Nurse | General Ward | CGH | Confirmed |
| karthik | Karthik Subramanian | CGH-0018 | Doctor | Consultant | Operation Theatre | CGH | Confirmed |
| aisha | Aisha Fernandes | CGH-0019 | Technician | Pharmacist | Pharmacy | CGH | Confirmed |
| rekha | Rekha Bhat | NWC-0020 | Nurse | Nursing Superintendent | Neonatal ICU | NWC | Confirmed |
| pooja | Pooja Hegde | NWC-0021 | Nurse | Staff Nurse | Neonatal ICU | NWC | Confirmed |
| suresh | Suresh Babu | CGH-0022 | Nurse | Staff Nurse | General Ward | CGH | On notice |
| divya | Divya Krishnan | CGH-0023 | Nurse | Staff Nurse | Intensive Care Unit | CGH | On notice |
| nikhil | Nikhil Verma | CGH-0024 | Doctor | Resident Medical Officer | Emergency | CGH | Confirmed |
| swathi | Swathi Gowda | CGH-0025 | Nurse | Staff Nurse | Intensive Care Unit | CGH | Probation |
| harish | Harish Patel | WFC-0026 | Doctor | Consultant | Outpatient Department | WFC | Confirmed |
| fatima | Fatima Sheikh | CGH-0027 | Technician | Lab Technician | Laboratory | CGH | Confirmed |
| ganesh | Ganesh Murthy | CGH-0028 | General Employee | Housekeeping Attendant | Housekeeping | CGH | Confirmed |
| shalini | Shalini Raj | CGH-0029 | Nurse | Staff Nurse | Operation Theatre | CGH | Confirmed |
| tarun | Tarun Malhotra | CGH-0030 | Doctor | Resident Medical Officer | Intensive Care Unit | CGH | Suspended |
