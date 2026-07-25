import './styles.css';

class PaymentGateway {
  constructor(options) {
    if (!options || !options.key || !options.orderId) {
      throw new Error("Missing required options: 'key' and 'orderId' are required.");
    }
    this.options = options;
    this.key = options.key;
    this.orderId = options.orderId;
    this.onSuccess = options.onSuccess || (() => {});
    this.onFailure = options.onFailure || (() => {});
    this.onClose = options.onClose || (() => {});
    this.modal = null;
    this.messageListener = null;
  }

  open() {
    if (document.getElementById('payment-gateway-modal')) {
      return;
    }

    // 1. Create modal container
    const modalContainer = document.createElement('div');
    modalContainer.id = 'payment-gateway-modal';
    modalContainer.setAttribute('data-testid', 'payment-modal');

    // 2. Create inner elements
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.onclick = () => this.close(); // clicking overlay closes modal

    const content = document.createElement('div');
    content.className = 'modal-content';

    const iframe = document.createElement('iframe');
    iframe.setAttribute('data-testid', 'payment-iframe');
    iframe.src = `http://localhost:3001/checkout?order_id=${encodeURIComponent(this.orderId)}&embedded=true`;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'close-button';
    closeBtn.setAttribute('data-testid', 'close-modal-button');
    closeBtn.innerHTML = '&times;';
    closeBtn.onclick = () => this.close();

    content.appendChild(iframe);
    content.appendChild(closeBtn);
    modalContainer.appendChild(overlay);
    modalContainer.appendChild(content);

    // 3. Append to body
    document.body.appendChild(modalContainer);
    this.modal = modalContainer;

    // 4. Setup message listener
    this.messageListener = (event) => {
      if (!event.data || typeof event.data !== 'object') return;

      const { type, data } = event.data;
      if (type === 'payment_success') {
        console.log('SDK received payment_success', data);
        this.onSuccess(data);
        this.close();
      } else if (type === 'payment_failed') {
        console.log('SDK received payment_failed', data);
        this.onFailure(data);
      } else if (type === 'close_modal') {
        console.log('SDK received close_modal');
        this.close();
      }
    };
    window.addEventListener('message', this.messageListener);
  }

  close() {
    if (this.modal) {
      if (this.modal.parentNode) {
        this.modal.parentNode.removeChild(this.modal);
      }
      this.modal = null;
    }
    if (this.messageListener) {
      window.removeEventListener('message', this.messageListener);
      this.messageListener = null;
    }
    this.onClose();
  }
}

window.PaymentGateway = PaymentGateway;

export default PaymentGateway;
export { PaymentGateway };
