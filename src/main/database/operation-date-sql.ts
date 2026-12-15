export type OperationDateBasis = 'created' | 'business';

export type OperationDateFilter = {
  date_from?: string;
  date_to?: string;
  date_basis?: OperationDateBasis;
  shift_id?: number | null;
};

type OperationAlias = 's' | 'sr' | 'se' | 'pi' | 'pr';

export function operationAccountingDateSql(alias: OperationAlias): string {
  const storedDate =
    alias === 'sr' ? '' : 'NULLIF(' + alias + ".business_date, ''),";

  return (
    'COALESCE(' +
    '(SELECT COALESCE(' +
    "NULLIF(cs.business_date, '')," +
    'erp_business_date(cs.opened_at)) ' +
    'FROM cash_shifts cs WHERE cs.id = ' +
    alias +
    '.shift_id LIMIT 1),' +
    storedDate +
    'erp_business_date(' +
    alias +
    '.created_at))'
  );
}

export function appendOperationDateFilters(
  where: string[],
  params: Array<string | number>,
  alias: OperationAlias,
  input?: OperationDateFilter,
) {
  const basis = input?.date_basis ?? 'business';

  if (basis !== 'created' && basis !== 'business') {
    throw new Error('Invalid operation date basis');
  }

  const dateSql =
    basis === 'created'
      ? 'erp_business_date(' + alias + '.created_at)'
      : operationAccountingDateSql(alias);

  if (input?.date_from) {
    where.push(dateSql + ' >= ?');
    params.push(input.date_from);
  }

  if (input?.date_to) {
    where.push(dateSql + ' <= ?');
    params.push(input.date_to);
  }

  if (input?.shift_id != null) {
    const shiftId = input.shift_id;

    if (!Number.isSafeInteger(shiftId) || shiftId < 0) {
      throw new Error('Invalid shift filter');
    }

    if (shiftId === 0) {
      where.push('IFNULL(' + alias + '.shift_id, 0) = 0');
    } else {
      where.push(alias + '.shift_id = ?');
      params.push(shiftId);
    }
  }
}
