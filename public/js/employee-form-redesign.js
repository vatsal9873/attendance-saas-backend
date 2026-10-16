/* SalarySathi employee onboarding redesign. Loaded by employees.html after the app globals are defined. */
function applyEmployeeFormRedesign() {
  const form = document.getElementById('employee-form');
  if (!form) return;
  const documentTypes = [
    ['aadhaar', 'Aadhaar Card', 'Identity proof'],
    ['pan', 'PAN Card', 'Tax identification'],
    ['bankProof', 'Bank Proof', 'Passbook or cancelled cheque'],
    ['addressProof', 'Address Proof', 'Residential address proof'],
    ['appointmentLetter', 'Appointment Letter', 'Employment document'],
    ['offerLetter', 'Offer Letter', 'Employment offer'],
    ['educationProof', 'Education Certificates', 'Degree and qualification documents'],
    ['experienceProof', 'Experience Certificates', 'Previous employment documents'],
    ['other', 'Other Documents', 'Additional supporting files']
  ];
  const card = ([key, label, description]) => `
    <div class="rounded-xl border border-slate-200 p-4 space-y-3">
      <div class="flex items-start justify-between gap-3">
        <div><h4 class="text-sm font-semibold text-slate-800">${label}</h4><p class="text-xs text-slate-500 mt-1">${description}</p></div>
        <label class="inline-flex items-center gap-2 text-xs text-slate-600"><input name="doc_${key}" type="checkbox" class="h-4 w-4"> Received</label>
      </div>
      <input name="documentFile-${key}" data-document-type="${key}" type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,.docx" class="input" aria-label="Upload ${label}">
      <p class="text-xs text-slate-400" data-file-status="${key}">Select one or more files; each up to 1.5 MB.</p>
    </div>`;
  form.innerHTML = `
  <div class="space-y-5">
    <section class="space-y-4">
      <div><h3 class="font-semibold text-slate-900 text-lg">Main Information</h3><p class="text-xs text-slate-500">Enter the essentials first. Leave Employee ID blank to generate it automatically.</p></div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <label class="field">Full name *<input required name="name" maxlength="255" class="input" placeholder="Employee full name"></label>
        <label class="field">Employee ID<input name="empCode" maxlength="50" class="input" placeholder="Auto-generated when blank"></label>
        <label class="field">Mobile number<input name="phone" type="tel" class="input" placeholder="Mobile number"></label>
        <label class="field">Work email<input name="email" type="email" class="input" placeholder="name@company.com"></label>
        <label class="field">Department *<input required name="department" maxlength="100" class="input" placeholder="e.g. IT"></label>
        <label class="field">Designation / role *<input required name="role" maxlength="100" class="input" placeholder="e.g. Software Engineer"></label>
        <label class="field">Joining date<input name="dateJoined" type="date" class="input"></label>
        <label class="field">Branch<select name="branchId" class="input"><option value="">No branch</option>${branchesCache.map(b => `<option value="${b.id}">${escHtml(b.name)}${b.code ? ` (${escHtml(b.code)})` : ''}</option>`).join('')}</select></label>
        <label class="field">Shift Policy<select name="shiftId" class="input"><option value="">No shift policy</option>${shiftsCache.map(s => `<option value="${s.id}">${escHtml(s.name)}</option>`).join('')}</select></label>
        <label class="field">Employment type<select name="employmentType" class="input"><option value="full_time">Full-time</option><option value="part_time">Part-time</option><option value="contract">Contract</option><option value="intern">Intern</option><option value="temporary">Temporary</option></select></label>
        <div class="md:col-span-2"><label class="field">Base Salary *
          <div class="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_150px] gap-2"><input required name="baseSalary" type="number" min="0" step="0.01" class="input" placeholder="Salary amount (₹)"><select required name="salaryUnit" class="input" aria-label="Base salary unit"><option value="month" selected>Per month</option><option value="day">Per day</option><option value="hour">Per hour</option></select></div>
        </label><p class="mt-2 text-xs text-slate-500">The selected unit controls payroll. Basic Salary, HRA and CTC remain separate salary-structure fields below.</p></div>
        <label class="field">Reporting manager<select name="reportingManagerId" class="input"><option value="">No manager</option>${employeesCache.filter(e => !currentEmployeeId || String(e.id) !== String(currentEmployeeId)).map(e => `<option value="${e.id}">${escHtml(e.name)} — ${escHtml(e.role || '')}</option>`).join('')}</select></label>
      </div>
      <p class="text-xs text-slate-500">* Required by current employee validation.</p>
    </section>
    <section class="rounded-xl border border-slate-200 overflow-hidden">
      <div class="bg-slate-50 border-b border-slate-200 px-4 py-3"><h3 class="font-semibold text-slate-900">Other Options</h3><p class="text-xs text-slate-500 mt-1">Optional fields are categorized below and collapsed by default.</p></div>
      <div class="p-4 space-y-3">
        <details class="rounded-lg border border-slate-200 p-4"><summary class="cursor-pointer font-semibold text-sm text-slate-800">Personal & Employment Details</summary>
          <div class="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
            <label class="field">Personal email<input name="personalEmail" type="email" class="input"></label>
            <label class="field">Date of birth<input name="dateOfBirth" type="date" class="input"></label>
            <label class="field">Gender<select name="gender" class="input"><option value="">Select</option><option>Male</option><option>Female</option><option>Other</option><option>Prefer not to say</option></select></label>
            <label class="field">Employee status<select name="status" class="input"><option>Active</option><option>Inactive</option><option>Resigned</option></select></label>
            <div class="md:col-span-2 rounded-xl border border-slate-200 bg-slate-50 p-4"><h4 class="text-sm font-semibold text-slate-800 mb-3">Profile photo</h4>
              <div class="flex flex-col sm:flex-row gap-4 items-start sm:items-center">
                <div class="w-24 h-24 rounded-full bg-white border border-slate-200 overflow-hidden flex items-center justify-center shrink-0"><img id="employee-photo-preview" alt="Employee profile photo" class="hidden w-full h-full object-cover"><div id="employee-photo-empty" class="text-slate-400"><span class="material-symbols-outlined text-4xl">person</span></div></div>
                <div class="flex-1 w-full"><label class="field">Upload photo<input name="profilePhotoFile" type="file" accept="image/jpeg,image/png,image/webp" class="input mt-2"></label><p id="employee-photo-status" class="text-xs text-slate-500 mt-2">JPG, PNG or WEBP; maximum 1.5 MB.</p><button type="button" id="remove-employee-photo" class="hidden mt-2 text-xs font-semibold text-red-600">Remove photo</button></div>
              </div>
            </div>
          </div>
        </details>
        <details class="rounded-lg border border-slate-200 p-4"><summary class="cursor-pointer font-semibold text-sm text-slate-800">Attendance & Biometric Setup</summary>
          <div class="mt-4 space-y-4"><div id="employee-attendance-summary" class="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">Attendance summary will load when viewing an employee.</div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label class="field">Biometric PIN / machine ID<input name="biometricPin" inputmode="numeric" class="input" placeholder="Digits only"></label>
              <label class="field">RFID / card ID<input name="rfidCard" class="input" placeholder="Optional"></label>
              <label class="field">Assigned device<select name="assignedDeviceId" class="input"><option value="">No device</option>${devicesCache.map(d => `<option value="${d.id}">${escHtml(d.name)}</option>`).join('')}</select></label>
              <label class="field">Fingerprint enrollment<select name="fingerprintEnrollmentStatus" class="input"><option value="not_enrolled">Not enrolled</option><option value="enrolled">Enrolled</option><option value="pending">Pending</option></select></label>
              <label class="field">Face enrollment<select name="faceEnrollmentStatus" class="input"><option value="not_enrolled">Not enrolled</option><option value="enrolled">Enrolled</option><option value="pending">Pending</option></select></label>
              <label class="field">Attendance policy<input name="attendancePolicy" class="input" placeholder="e.g. Standard"></label>
              <label class="field">Late / early policy<input name="latePolicy" class="input" placeholder="e.g. Standard grace 10 min"></label>
            </div><p class="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600">Weekly offs come from Shift Policy. Do not store raw fingerprint/face templates in this profile.</p>
          </div>
        </details>
        <details class="rounded-lg border border-slate-200 p-4"><summary class="cursor-pointer font-semibold text-sm text-slate-800">Salary, Bank & Compliance</summary>
          <div class="mt-4 space-y-4"><div id="employee-payroll-summary" class="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">Payroll summary will load when viewing an employee.</div><p class="text-xs text-slate-500">CTC is an employer package cost, not an additional employee earning. Sensitive identity/bank information is encrypted.</p>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label class="field">Aadhaar number<input name="aadhaar" inputmode="numeric" maxlength="12" class="input sensitive" placeholder="12 digits"></label><label class="field">PAN<input name="pan" maxlength="10" class="input sensitive uppercase" placeholder="10 characters"></label>
              <label class="field">UAN<input name="uan" inputmode="numeric" class="input sensitive"></label><label class="field">ESIC / IP number<input name="esicIp" class="input sensitive"></label>
              <label class="field">Bank name<input name="bankName" class="input sensitive"></label><label class="field">Account holder name<input name="bankAccountHolderName" class="input sensitive"></label>
              <label class="field">Bank account number<input name="bankAccountNumber" class="input sensitive"></label><label class="field">IFSC<input name="ifsc" maxlength="11" class="input sensitive uppercase"></label>
              <label class="field">Bank branch<input name="bankBranch" class="input sensitive"></label><label class="field">Payment mode<select name="paymentMode" class="input sensitive"><option value="bank_transfer">Bank transfer</option><option value="upi">UPI</option><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="other">Other</option></select></label>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              <label class="field">Monthly CTC<input name="monthlyCtc" type="number" min="0" step="0.01" class="input" placeholder="₹"></label><label class="field">Basic Salary<input name="basicSalary" type="number" min="0" step="0.01" class="input" placeholder="₹"></label><label class="field">HRA<input name="hra" type="number" min="0" step="0.01" class="input" placeholder="₹"></label><label class="field">Special allowance<input name="specialAllowance" type="number" min="0" step="0.01" class="input" placeholder="₹"></label><label class="field">Variable pay<input name="variablePay" type="number" min="0" step="0.01" class="input" placeholder="₹"></label><label class="field">Overtime rate<input name="overtimeRate" type="number" min="0" step="0.01" class="input" placeholder="₹ per hour"></label>
            </div>
            <div class="flex flex-wrap gap-3 text-sm"><label class="checkbox"><input name="pfApplicable" type="checkbox"> PF applicable</label><label class="checkbox"><input name="esicApplicable" type="checkbox"> ESIC applicable</label><label class="checkbox"><input name="ptApplicable" type="checkbox"> Professional tax</label><label class="checkbox"><input name="tdsApplicable" type="checkbox"> TDS applicable</label></div>
          </div>
        </details>
        <details class="rounded-lg border border-slate-200 p-4"><summary class="cursor-pointer font-semibold text-sm text-slate-800">Address & Emergency Contacts</summary>
          <div class="mt-4 space-y-4"><div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label class="field">Current address<textarea name="currentAddress" class="input h-24"></textarea></label><label class="field">Permanent address<textarea name="permanentAddress" class="input h-24"></textarea></label><label class="field">City<input name="city" class="input"></label><label class="field">State<input name="state" value="Gujarat" class="input"></label><label class="field">Pincode<input name="pincode" inputmode="numeric" class="input"></label><label class="field">Country<input name="country" value="India" class="input"></label>
          </div><div class="border-t pt-4"><h4 class="font-semibold text-slate-800 mb-3">Emergency contact</h4><div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label class="field">Name<input name="emergencyContactName" class="input"></label><label class="field">Relationship<input name="emergencyContactRelationship" class="input"></label><label class="field">Mobile<input name="emergencyContactPhone" class="input"></label><label class="field">Alternate mobile<input name="emergencyContactAlternatePhone" class="input"></label><label class="field md:col-span-2">Address<textarea name="emergencyContactAddress" class="input h-20"></textarea></label>
          </div></div></div>
        </details>
        <details class="rounded-lg border border-slate-200 p-4"><summary class="cursor-pointer font-semibold text-sm text-slate-800">Nominee Details</summary>
          <div class="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4"><label class="field">Name<input name="nomineeName" class="input"></label><label class="field">Relationship<input name="nomineeRelationship" class="input"></label><label class="field">Date of birth<input name="nomineeDateOfBirth" type="date" class="input"></label><label class="field">Mobile<input name="nomineePhone" class="input"></label><label class="field">Share %<input name="nomineePercentage" type="number" min="0" max="100" step="0.01" class="input"></label><label class="field md:col-span-2">Address<textarea name="nomineeAddress" class="input h-20"></textarea></label></div>
        </details>
        <details class="rounded-lg border border-slate-200 p-4"><summary class="cursor-pointer font-semibold text-sm text-slate-800">Documents</summary>
          <div class="mt-4 space-y-4"><p class="text-xs text-slate-500">Upload each file under its document category. Education, experience and other categories accept multiple files.</p>
            <div class="grid grid-cols-1 xl:grid-cols-2 gap-3">${documentTypes.map(card).join('')}</div><div id="secure-documents-list" class="space-y-2"></div><div id="employee-status-history" class="space-y-2"></div>
          </div>
        </details>
      </div>
    </section>
    <p id="form-error" class="hidden text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg p-3"></p>
    <div class="pt-5 border-t border-slate-200 flex justify-end gap-3"><button type="button" onclick="closeEmployeeModal()" class="h-10 px-4 border border-slate-300 rounded-lg text-sm">Cancel</button><button type="submit" id="save-btn" class="h-10 px-5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-semibold">Save Employee</button></div>
  </div>`;
  const tabs = document.getElementById('step-tabs');
  if (tabs?.parentElement) tabs.parentElement.classList.add('hidden');
  const title = document.querySelector('#modal-title');
  if (title?.nextElementSibling) title.nextElementSibling.textContent = 'Start with Main Information; open Other Options for additional details.';
  form.querySelector('[name="profilePhotoFile"]')?.addEventListener('change', function(){handleEmployeePhotoSelection(this);});
  form.querySelector('#remove-employee-photo')?.addEventListener('click', removeEmployeePhoto);
  form.querySelectorAll('[data-document-type]').forEach(input => input.addEventListener('change',()=>{
    const status=form.querySelector('[data-file-status="'+input.dataset.documentType+'"]');
    if(status) status.textContent = input.files?.length ? input.files.length+' file(s) selected. Each file is limited to 1.5 MB.' : 'Select one or more files; each up to 1.5 MB.';
  }));
  renderStepTabs();
}
