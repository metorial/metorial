// Linear stores estimates as numbers and lets a team pick the scale; the extended scale
// adds the last two values. The schema documents the T-shirt sizes. The other scales aren't
// in the API and are those offered in Linear's team settings.
let scales: Record<string, number[]> = {
  exponential: [1, 2, 4, 8, 16, 32, 64],
  fibonacci: [1, 2, 3, 5, 8, 13, 21],
  linear: [1, 2, 3, 4, 5, 6, 7],
  tShirt: [1, 2, 3, 5, 8, 13, 21]
};
let shirtSizes = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];

export let estimateScale = (team: {
  issueEstimationType?: string;
  issueEstimationAllowZero?: boolean;
  issueEstimationExtended?: boolean;
}) => {
  let values = scales[team.issueEstimationType ?? ''];
  if (!values) return [];

  let scale = values
    .slice(0, team.issueEstimationExtended ? undefined : -2)
    .map((value, i) => ({
      value,
      label: team.issueEstimationType === 'tShirt' ? shirtSizes[i]! : String(value)
    }));
  return team.issueEstimationAllowZero ? [{ value: 0, label: '0' }, ...scale] : scale;
};
