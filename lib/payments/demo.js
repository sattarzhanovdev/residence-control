// Демо-оплата: имитирует страницу банка. Деньги не списываются.
// Житель открывает ссылку, нажимает «Оплатить» — счёт становится оплаченным.
module.exports = function demoProvider({ publicUrl }) {
  return {
    title: 'Демо-оплата',
    configured: () => true,
    async create({ paymentId }) {
      return { type: 'redirect', url: `${publicUrl()}/pay/demo/${paymentId}` };
    },
  };
};
