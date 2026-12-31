-- Issued credit notes are accounting documents, not editable invoice fields.
-- Corrections use a new credit note (bounded by the invoice's paid total) and
-- ledger entries; the original document and its source reference remain intact.
DROP TRIGGER IF EXISTS trg_credit_notes_immutable ON public.credit_notes;
CREATE TRIGGER trg_credit_notes_immutable
BEFORE UPDATE OR DELETE ON public.credit_notes
FOR EACH ROW EXECUTE FUNCTION public.prevent_commercial_mutation();
